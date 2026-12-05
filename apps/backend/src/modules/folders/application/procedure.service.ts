import type { ProcedureInput, ProcedureSummary } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { notFound } from '../../../shared/errors.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import type { AccessService, Subject } from './access.service.js';
import type { Actor } from './folder.service.js';

const toSummary = (p: Prisma.ProcedureGetPayload<object>): ProcedureSummary => ({
  id: p.id,
  folderId: p.folderId,
  kind: p.kind,
  title: p.title,
  body: p.body,
  lastVerifiedAt: p.lastVerifiedAt?.toISOString() ?? null,
  updatedAt: p.updatedAt.toISOString(),
});

/** Procédures Markdown libres rattachées à un dossier ; lecture soumise à l'ACL de la racine. */
export class ProcedureService {
  constructor(
    private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async list(subject: Subject, folderId: string): Promise<ProcedureSummary[]> {
    await this.access.assertRead(subject, folderId);
    const rows = await this.db.procedure.findMany({
      where: { folderId },
      orderBy: [{ kind: 'asc' }, { title: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toSummary);
  }

  async create(folderId: string, input: ProcedureInput, a: Actor): Promise<ProcedureSummary> {
    if (!(await this.db.folder.findUnique({ where: { id: folderId }, select: { id: true } }))) {
      throw notFound();
    }
    const row = await this.db.procedure.create({
      data: {
        folderId,
        kind: input.kind,
        title: input.title.trim(),
        body: input.body,
        lastVerifiedAt: input.lastVerifiedAt ? new Date(input.lastVerifiedAt) : null,
      },
    });
    await this.record(a, 'procedure.create', row.id);
    return toSummary(row);
  }

  async update(id: string, input: Partial<ProcedureInput>, a: Actor): Promise<ProcedureSummary> {
    if (!(await this.db.procedure.findUnique({ where: { id }, select: { id: true } })))
      throw notFound();
    const row = await this.db.procedure.update({
      where: { id },
      data: {
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.lastVerifiedAt !== undefined
          ? {
              lastVerifiedAt: input.lastVerifiedAt === null ? null : new Date(input.lastVerifiedAt),
            }
          : {}),
      },
    });
    await this.record(a, 'procedure.update', id);
    return toSummary(row);
  }

  async remove(id: string, a: Actor): Promise<void> {
    const res = await this.db.procedure.deleteMany({ where: { id } });
    if (res.count !== 1) throw notFound();
    await this.record(a, 'procedure.delete', id);
  }

  private record(a: Actor, type: string, id: string) {
    return this.audit.record({
      actor: a.ownerId,
      type,
      result: 'success',
      correlationId: a.correlationId,
      resource: `procedure:${id}`,
    });
  }
}
