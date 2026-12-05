import { randomUUID } from 'node:crypto';
import type { DocumentSummary } from '@relais/contracts';
import type { Readable } from 'node:stream';
import type { Db } from '../../../db.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { AppError, notFound, validation } from '../../../shared/errors.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import { detectMime, isPreviewable, parseRange, sanitizeFileName } from '../domain/documents.js';
import type { FileStore } from '../infrastructure/file-store.js';
import type { AccessService, Subject } from './access.service.js';
import type { Actor } from './folder.service.js';

const toSummary = (d: Prisma.DocumentGetPayload<object>): DocumentSummary => ({
  id: d.id,
  folderId: d.folderId,
  name: d.name,
  mimeType: d.mimeType,
  size: Number(d.size),
  sha256: d.sha256,
  createdAt: d.createdAt.toISOString(),
  previewable: isPreviewable(d.mimeType),
});

export interface OpenedDocument {
  doc: DocumentSummary;
  stream: Readable;
  /** Plage servie (206) ; null pour le contenu complet (200). */
  range: { start: number; end: number } | null;
}

/** Documents internes : dépôt, renommage et suppression par l'administrateur ; lecture soumise à l'ACL. */
export class DocumentService {
  constructor(
    private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly files: FileStore,
    private readonly maxBytes: number,
  ) {}

  get maxUploadBytes(): number {
    return this.maxBytes;
  }

  async list(subject: Subject, folderId: string): Promise<DocumentSummary[]> {
    await this.access.assertRead(subject, folderId);
    const rows = await this.db.document.findMany({
      where: { folderId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toSummary);
  }

  async upload(
    folderId: string,
    rawName: string,
    source: AsyncIterable<Buffer>,
    a: Actor,
  ): Promise<DocumentSummary> {
    const name = sanitizeFileName(rawName);
    if (!name) throw validation('Nom de fichier invalide.');
    if (!(await this.db.folder.findUnique({ where: { id: folderId }, select: { id: true } }))) {
      throw notFound();
    }
    const id = randomUUID();
    const stored = await this.files.write(id, source, this.maxBytes);
    try {
      const row = await this.db.document.create({
        data: {
          id,
          folderId,
          name,
          mimeType: detectMime(name, stored.head),
          size: BigInt(stored.size),
          sha256: stored.sha256,
        },
      });
      await this.record(a, 'document.upload', id, { size: stored.size });
      return toSummary(row);
    } catch (e) {
      await this.files.remove(id);
      // Dossier supprimé pendant le dépôt : même réponse qu'un dossier absent.
      if ((e as { code?: string }).code === 'P2003') throw notFound();
      throw e;
    }
  }

  async rename(id: string, rawName: string, a: Actor): Promise<DocumentSummary> {
    const name = sanitizeFileName(rawName);
    if (!name) throw validation('Nom de fichier invalide.');
    const current = await this.db.document.findUnique({ where: { id } });
    if (!current) throw notFound();
    // Le type validé au dépôt est conservé : renommer ne change jamais la manière dont le fichier est servi.
    const row = await this.db.document.update({ where: { id }, data: { name } });
    await this.record(a, 'document.rename', id);
    return toSummary(row);
  }

  async remove(id: string, a: Actor): Promise<void> {
    const res = await this.db.document.deleteMany({ where: { id } });
    if (res.count !== 1) throw notFound();
    await this.files.remove(id);
    await this.record(a, 'document.delete', id);
  }

  /** Autorisation vérifiée à chaque lecture, y compris pour chaque plage d'un téléchargement repris. */
  async open(
    subject: Subject,
    id: string,
    rangeHeader: string | undefined,
    a: Actor,
  ): Promise<OpenedDocument> {
    const row = await this.db.document.findUnique({ where: { id } });
    if (!row) throw notFound();
    await this.access.assertRead(subject, row.folderId);
    const doc = toSummary(row);
    const r = parseRange(rangeHeader, doc.size);
    if (r.kind === 'invalid') {
      throw new AppError(416, 'range_not_satisfiable', 'Plage demandée non satisfaisante.');
    }
    const range = r.kind === 'partial' ? { start: r.start, end: r.end } : null;
    const stream = range
      ? this.files.read(id, doc.size, range.start, range.end)
      : this.files.read(id, doc.size);
    if (!range || range.start === 0) await this.record(a, 'document.download', id);
    return { doc, stream, range };
  }

  private record(a: Actor, type: string, id: string, metadata?: Record<string, number>) {
    return this.audit.record({
      actor: a.ownerId,
      type,
      result: 'success',
      correlationId: a.correlationId,
      resource: `document:${id}`,
      ...(metadata ? { metadata } : {}),
    });
  }
}
