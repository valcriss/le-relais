import type { Readable } from 'node:stream';
import type { FileSourceView, RemoteEntry, RemoteListing } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { AppError, conflict, notFound, validation } from '../../../shared/errors.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import { type Subject, type AccessService } from '../../folders/application/access.service.js';
import { isPreviewable, mimeByExtension } from '../../folders/domain/documents.js';
import { joinRel, normalizeRelPath } from '../domain/paths.js';
import type { AgentService } from './agent.service.js';
import type { AgentBroker, JobKind, Outcome } from './broker.js';

export interface Actor {
  ownerId: string;
  correlationId: string;
}

const LIST_TIMEOUT_MS = 20_000;
const READ_TIMEOUT_MS = 30_000;
const MAX_LISTING_BYTES = 2 * 1024 * 1024;
const RANGE = /^bytes=(?:\d+-\d*|-\d+)$/;
const THUMB_EXT = new Set(['jpg', 'jpeg', 'png', 'gif']);

export interface OpenedRemote {
  name: string;
  mimeType: string;
  previewable: boolean;
  size: number;
  range: { start: number; end: number } | null;
  stream: Readable;
}

async function readAll(body: Readable, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of body) {
    n += (c as Buffer).length;
    if (n > limit) {
      body.destroy();
      throw new AppError(502, 'agent_error', 'Réponse de l’agent trop volumineuse.');
    }
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Sources de fichiers distantes : lecture seule par un agent ; droits revérifiés à chaque lecture. */
export class SourceService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly access: AccessService,
    private readonly agents: AgentService,
    private readonly broker: AgentBroker,
    private readonly audit: AuditService,
  ) {}

  private record(a: Actor, type: string, id: string) {
    return this.audit.record({
      actor: a.ownerId,
      type,
      result: 'success',
      correlationId: a.correlationId,
      resource: `source:${id}`,
    });
  }

  private view(
    s: {
      id: string;
      folderId: string;
      name: string;
      agentId: string;
      resourceId: string;
      subPath: string;
    },
    agent: {
      name: string;
      revokedAt: Date | null;
      enrolledAt: Date | null;
      lastSeenAt: Date | null;
      resources: { resourceId: string; label: string }[];
    },
  ): FileSourceView {
    return {
      id: s.id,
      folderId: s.folderId,
      name: s.name,
      agentId: s.agentId,
      agentName: agent.name,
      resourceId: s.resourceId,
      resourceLabel:
        agent.resources.find((r) => r.resourceId === s.resourceId)?.label ?? s.resourceId,
      subPath: s.subPath,
      agentStatus: this.agents.statusOf(agent),
      lastSeenAt: agent.lastSeenAt?.toISOString() ?? null,
    };
  }

  async forFolder(subject: Subject, folderId: string): Promise<FileSourceView[]> {
    await this.access.assertRead(subject, folderId);
    const rows = await this.db.fileSource.findMany({
      where: { folderId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      include: { agent: { include: { resources: true } } },
    });
    return rows.map((r) => this.view(r, r.agent));
  }

  private async checkTarget(agentId: string, resourceId: string, subPath: string | undefined) {
    const rel = normalizeRelPath(subPath ?? '');
    if (rel === null) throw validation('Sous-chemin invalide.');
    const agent = await this.db.agent.findUnique({
      where: { id: agentId },
      include: { resources: true },
    });
    if (!agent || agent.revokedAt) throw validation('Agent inconnu ou révoqué.');
    if (!agent.resources.some((r) => r.resourceId === resourceId && r.kind === 'files')) {
      throw validation('Ressource de fichiers non déclarée par cet agent.');
    }
    return rel;
  }

  async create(
    folderId: string,
    input: { name: string; agentId: string; resourceId: string; subPath?: string },
    a: Actor,
  ): Promise<FileSourceView> {
    if (!(await this.db.folder.findUnique({ where: { id: folderId } }))) throw notFound();
    const subPath = await this.checkTarget(input.agentId, input.resourceId, input.subPath);
    const row = await this.db.fileSource.create({
      data: {
        folderId,
        name: input.name.trim(),
        agentId: input.agentId,
        resourceId: input.resourceId,
        subPath,
      },
      include: { agent: { include: { resources: true } } },
    });
    await this.record(a, 'source.created', row.id);
    return this.view(row, row.agent);
  }

  async update(
    id: string,
    input: { name?: string; subPath?: string },
    a: Actor,
  ): Promise<FileSourceView> {
    const cur = await this.db.fileSource.findUnique({ where: { id } });
    if (!cur) throw notFound();
    const subPath =
      input.subPath === undefined
        ? undefined
        : await this.checkTarget(cur.agentId, cur.resourceId, input.subPath);
    const row = await this.db.fileSource.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(subPath !== undefined ? { subPath } : {}),
      },
      include: { agent: { include: { resources: true } } },
    });
    await this.record(a, 'source.updated', id);
    return this.view(row, row.agent);
  }

  async remove(id: string, a: Actor): Promise<void> {
    const res = await this.db.fileSource.deleteMany({ where: { id } });
    if (res.count !== 1) throw notFound();
    await this.record(a, 'source.deleted', id);
  }

  /** Source + autorisation de lecture du dossier + agent joignable ; chemin confiné sous le sous-chemin déclaré. */
  private async target(subject: Subject, id: string, path: string) {
    const src = await this.db.fileSource.findUnique({
      where: { id },
      include: { agent: { include: { resources: true } } },
    });
    if (!src) throw notFound();
    await this.access.assertRead(subject, src.folderId);
    const rel = normalizeRelPath(path);
    if (rel === null) throw validation('Chemin invalide.');
    if (this.agents.statusOf(src.agent) !== 'online') {
      const seen = src.agent.lastSeenAt?.toISOString() ?? 'jamais';
      throw new AppError(
        503,
        'agent_unavailable',
        `L’agent « ${src.agent.name} » est indisponible (dernière activité : ${seen}).`,
      );
    }
    return { src, rel, full: joinRel(src.subPath, rel) };
  }

  private fail(code: string): never {
    const map: Record<string, [number, string, string]> = {
      not_found: [404, 'not_found', 'Ressource introuvable.'],
      forbidden_path: [404, 'not_found', 'Ressource introuvable.'],
      not_regular: [404, 'not_found', 'Ressource introuvable.'],
      range_not_satisfiable: [416, 'range_not_satisfiable', 'Plage demandée non satisfaisante.'],
      too_large: [413, 'too_large', 'Fichier trop volumineux pour cette opération.'],
      resource_unavailable: [
        503,
        'agent_unavailable',
        'La ressource est indisponible sur le serveur cible.',
      ],
      agent_unavailable: [503, 'agent_unavailable', 'L’agent est indisponible.'],
      timeout: [504, 'agent_timeout', 'L’agent n’a pas répondu à temps.'],
    };
    const [status, c, msg] = map[code] ?? [502, 'agent_error', 'Réponse inattendue de l’agent.'];
    throw new AppError(status, c, msg);
  }

  private async run(
    agentId: string,
    kind: JobKind,
    resourceId: string,
    path: string,
    timeout: number,
    range?: string,
    signal?: AbortSignal,
  ): Promise<Extract<Outcome, { ok: true }>> {
    const out = await this.broker.submit(
      agentId,
      { kind, resourceId, path, ...(range ? { range } : {}) },
      timeout,
      signal,
    );
    return out.ok ? out : this.fail(out.code);
  }

  async browse(subject: Subject, id: string, path: string, a: Actor): Promise<RemoteListing> {
    const { src, rel, full } = await this.target(subject, id, path);
    const out = await this.run(src.agentId, 'fs.list', src.resourceId, full, LIST_TIMEOUT_MS);
    let parsed: { entries?: unknown; truncated?: unknown };
    try {
      parsed = JSON.parse(await readAll(out.body, MAX_LISTING_BYTES)) as typeof parsed;
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw new AppError(502, 'agent_error', 'Réponse inattendue de l’agent.');
    }
    const raw = Array.isArray(parsed.entries) ? (parsed.entries as Record<string, unknown>[]) : [];
    const entries: RemoteEntry[] = [];
    for (const e of raw) {
      const name = typeof e['name'] === 'string' ? e['name'] : '';
      // Un nom renvoyé par l'agent ne peut jamais contenir de séparateur : défense en profondeur.
      if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..')
        continue;
      const isDir = e['type'] === 'dir';
      const mime = isDir ? 'inode/directory' : mimeByExtension(name);
      const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
      entries.push({
        name,
        type: isDir ? 'dir' : 'file',
        size: isDir ? 0 : Math.max(0, Number(e['size']) || 0),
        modifiedAt: new Date(Number(e['modifiedAt']) || 0).toISOString(),
        mimeType: mime,
        previewable: !isDir && isPreviewable(mime) && e['sniffOk'] === true,
        thumbnail: !isDir && THUMB_EXT.has(ext) && e['sniffOk'] === true,
      });
    }
    await this.record(a, 'source.browsed', id);
    return { path: rel, entries, truncated: parsed.truncated === true };
  }

  async open(
    subject: Subject,
    id: string,
    path: string,
    rangeHeader: string | undefined,
    a: Actor,
    signal?: AbortSignal,
  ): Promise<OpenedRemote> {
    const { src, rel, full } = await this.target(subject, id, path);
    if (rel === '') throw validation('Chemin de fichier requis.');
    if (rangeHeader !== undefined && !RANGE.test(rangeHeader.trim())) {
      throw new AppError(416, 'range_not_satisfiable', 'Plage demandée non satisfaisante.');
    }
    const out = await this.run(
      src.agentId,
      'fs.read',
      src.resourceId,
      full,
      READ_TIMEOUT_MS,
      rangeHeader?.trim(),
      signal,
    );
    const size = Number(out.meta['size']);
    const start = Number(out.meta['start']);
    const end = Number(out.meta['end']);
    // Fichier vide : l'agent annonce la plage vide (0, -1) ; sinon 0 <= début <= fin < taille.
    const valid = size === 0 ? start === 0 && end === -1 : start >= 0 && end >= start && end < size;
    if (![size, start, end].every(Number.isSafeInteger) || size < 0 || !valid) {
      out.body.destroy();
      throw new AppError(502, 'agent_error', 'Réponse inattendue de l’agent.');
    }
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    const mimeType = mimeByExtension(name);
    const partial = out.meta['partial'] === true;
    if (!partial || start === 0) await this.record(a, 'source.download', id);
    return {
      name,
      mimeType,
      previewable: isPreviewable(mimeType) && out.meta['sniffOk'] === true,
      size,
      range: partial ? { start, end } : null,
      stream: out.body,
    };
  }

  /** Miniature JPEG produite par l'agent (images décodables, taille bornée) ; jamais d'original redimensionné ici. */
  async thumbnail(
    subject: Subject,
    id: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<Readable> {
    const { src, rel, full } = await this.target(subject, id, path);
    const ext = rel.includes('.') ? rel.slice(rel.lastIndexOf('.') + 1).toLowerCase() : '';
    if (!THUMB_EXT.has(ext))
      throw conflict('not_an_image', 'Aucune miniature pour ce type de fichier.');
    const out = await this.run(
      src.agentId,
      'fs.thumb',
      src.resourceId,
      full,
      READ_TIMEOUT_MS,
      undefined,
      signal,
    );
    return out.body;
  }
}
