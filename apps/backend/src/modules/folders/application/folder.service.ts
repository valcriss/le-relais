import {
  type AccessChange,
  type FolderCreateRequest,
  type FolderDetail,
  type FolderMoveRequest,
  type FolderSummary,
  type FolderUpdateRequest,
  type MovePreview,
  templateById,
  validateFolderConfig,
} from '@relais/contracts';
import type { Db } from '../../../db.js';
import { Prisma } from '../../../generated/prisma/client.js';
import type { Clock } from '../../../shared/clock.js';
import { conflict, notFound, validation } from '../../../shared/errors.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import type { FileStore } from '../infrastructure/file-store.js';
import { type AccessService, MAX_DEPTH, OWNER, type Q, type Subject } from './access.service.js';

/** Verrou consultatif unique pour toute mutation de l'arbre : sérialise créations, déplacements, suppressions. */
const TREE_LOCK = 4_203_001;

export interface Actor {
  ownerId: string;
  correlationId: string;
}

type FolderRow = Prisma.FolderGetPayload<object>;

const summary = (f: FolderRow): FolderSummary => ({
  id: f.id,
  parentId: f.parentId,
  template: f.template,
  name: f.name,
  icon: f.icon,
  position: f.position,
  priority: f.priority,
});

export class FolderService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly files: FileStore,
  ) {}

  private lock(q: Q): Promise<unknown> {
    return q.$executeRaw`SELECT pg_advisory_xact_lock(${TREE_LOCK})`;
  }

  private async depthOf(q: Q, id: string): Promise<number> {
    const rows = await q.$queryRaw<{ n: bigint }[]>(Prisma.sql`
      WITH RECURSIVE up AS (
        SELECT id, "parentId" FROM "Folder" WHERE id = ${id}
        UNION ALL
        SELECT f.id, f."parentId" FROM "Folder" f JOIN up ON f.id = up."parentId"
      )
      SELECT count(*) AS n FROM up`);
    return Number(rows[0]!.n);
  }

  /** Dossier et tous ses descendants, avec leur profondeur relative. */
  private async subtree(q: Q, id: string): Promise<{ id: string; depth: number }[]> {
    const rows = await q.$queryRaw<{ id: string; depth: number }[]>(Prisma.sql`
      WITH RECURSIVE down AS (
        SELECT id, 0 AS depth FROM "Folder" WHERE id = ${id}
        UNION ALL
        SELECT c.id, down.depth + 1 FROM "Folder" c JOIN down ON c."parentId" = down.id
      )
      SELECT id, depth FROM down`);
    return rows;
  }

  list(subject: Subject, opts: { search?: string; limit?: number; offset?: number }) {
    return this.access.listFolders(subject, opts);
  }

  async get(subject: Subject, id: string): Promise<FolderDetail> {
    await this.access.assertRead(subject, id);
    const f = await this.db.folder.findUniqueOrThrow({ where: { id } });
    const path = await this.db.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`
      WITH RECURSIVE up AS (
        SELECT id, name, "parentId", 0 AS depth FROM "Folder" WHERE id = ${id}
        UNION ALL
        SELECT p.id, p.name, p."parentId", up.depth + 1 FROM "Folder" p JOIN up ON p.id = up."parentId"
      )
      SELECT id, name FROM up ORDER BY depth DESC`);
    const childCount = await this.db.folder.count({ where: { parentId: id } });
    return {
      ...summary(f),
      description: f.description,
      instructions: f.instructions,
      lastVerifiedAt: f.lastVerifiedAt?.toISOString() ?? null,
      config: f.config as Record<string, unknown>,
      bitwardenRefs: f.bitwardenRefs,
      version: f.version,
      createdAt: f.createdAt.toISOString(),
      updatedAt: f.updatedAt.toISOString(),
      rootId: path[0]!.id,
      path,
      childCount,
    };
  }

  async create(input: FolderCreateRequest, a: Actor): Promise<FolderDetail> {
    const checked = validateFolderConfig(input.template, input.config ?? {});
    if (!checked.ok) throw validation(checked.errors.join(' ; '));
    const parentId = input.parentId ?? null;
    const id = await this.db.$transaction(async (tx) => {
      await this.lock(tx);
      if (parentId !== null) {
        if (!(await tx.folder.findUnique({ where: { id: parentId }, select: { id: true } }))) {
          throw notFound();
        }
        if ((await this.depthOf(tx, parentId)) + 1 > MAX_DEPTH) {
          throw conflict('max_depth', 'Profondeur maximale de l’arborescence atteinte.');
        }
      }
      const last = await tx.folder.aggregate({ where: { parentId }, _max: { position: true } });
      const row = await tx.folder.create({
        data: {
          parentId,
          template: input.template,
          name: input.name.trim(),
          description: input.description ?? '',
          icon: input.icon ?? templateById(input.template)!.icon,
          instructions: input.instructions ?? '',
          priority: input.priority ?? 'normal',
          config: checked.value as Prisma.InputJsonObject,
          bitwardenRefs: input.bitwardenRefs ?? [],
          position: (last._max.position ?? -1) + 1,
        },
      });
      return row.id;
    });
    await this.audit.record({
      actor: a.ownerId,
      type: 'folder.create',
      result: 'success',
      correlationId: a.correlationId,
      resource: `folder:${id}`,
      metadata: { template: input.template },
    });
    return this.get(OWNER, id);
  }

  async update(id: string, input: FolderUpdateRequest, a: Actor): Promise<FolderDetail> {
    const current = await this.db.folder.findUnique({ where: { id } });
    if (!current) throw notFound();
    let config: Prisma.InputJsonObject | undefined;
    if (input.config !== undefined) {
      const checked = validateFolderConfig(current.template, input.config);
      if (!checked.ok) throw validation(checked.errors.join(' ; '));
      config = checked.value as Prisma.InputJsonObject;
    }
    const { version, lastVerifiedAt, ...rest } = input;
    const res = await this.db.folder.updateMany({
      where: { id, version },
      data: {
        ...(rest.name !== undefined ? { name: rest.name.trim() } : {}),
        ...(rest.description !== undefined ? { description: rest.description } : {}),
        ...(rest.icon !== undefined ? { icon: rest.icon } : {}),
        ...(rest.instructions !== undefined ? { instructions: rest.instructions } : {}),
        ...(rest.priority !== undefined ? { priority: rest.priority } : {}),
        ...(rest.bitwardenRefs !== undefined ? { bitwardenRefs: rest.bitwardenRefs } : {}),
        ...(config !== undefined ? { config } : {}),
        ...(lastVerifiedAt !== undefined
          ? { lastVerifiedAt: lastVerifiedAt === null ? null : new Date(lastVerifiedAt) }
          : {}),
        version: { increment: 1 },
        updatedAt: this.clock.now(),
      },
    });
    if (res.count !== 1) {
      throw conflict('version_conflict', 'Le dossier a été modifié entre-temps : rechargez-le.');
    }
    await this.audit.record({
      actor: a.ownerId,
      type: 'folder.update',
      result: 'success',
      correlationId: a.correlationId,
      resource: `folder:${id}`,
      metadata: {
        fields: Object.keys(input)
          .filter((k) => k !== 'version')
          .join(','),
      },
    });
    return this.get(OWNER, id);
  }

  async remove(id: string, a: Actor): Promise<void> {
    const documentIds = await this.db.$transaction(async (tx) => {
      await this.lock(tx);
      if (!(await tx.folder.findUnique({ where: { id }, select: { id: true } }))) throw notFound();
      if ((await tx.folder.count({ where: { parentId: id } })) > 0) {
        throw conflict('folder_not_empty', 'Le dossier contient des sous-dossiers.');
      }
      const docs = await tx.document.findMany({ where: { folderId: id }, select: { id: true } });
      await tx.folder.delete({ where: { id } });
      return docs.map((d) => d.id);
    });
    // Contenus chiffrés supprimés après la validation de la transaction (un orphelin est sans danger).
    await Promise.all(documentIds.map((d) => this.files.remove(d)));
    await this.audit.record({
      actor: a.ownerId,
      type: 'folder.delete',
      result: 'success',
      correlationId: a.correlationId,
      resource: `folder:${id}`,
      metadata: { documents: documentIds.length },
    });
  }

  /**
   * Calcule l'effet d'un déplacement sur les droits effectifs. Règles : déplacer une racine sous une autre
   * racine supprime ses ACL propres ; promouvoir un descendant en racine ne crée AUCUNE ACL implicite
   * (proposition conservatrice, à confirmer par le propriétaire) ; réordonner au même niveau ne change rien.
   */
  private async plan(q: Q, id: string, parentId: string | null) {
    const folder = await q.folder.findUnique({ where: { id } });
    if (!folder) throw notFound();
    let newDepth = 1;
    if (parentId !== null) {
      if (!(await q.folder.findUnique({ where: { id: parentId }, select: { id: true } }))) {
        throw notFound();
      }
      newDepth = (await this.depthOf(q, parentId)) + 1;
    }
    const tree = await this.subtree(q, id);
    if (tree.some((t) => t.id === parentId)) {
      throw conflict('folder_cycle', 'Un dossier ne peut pas être déplacé dans lui-même.');
    }
    const height = Math.max(...tree.map((t) => t.depth));
    if (newDepth + height > MAX_DEPTH) {
      throw conflict('max_depth', 'Profondeur maximale de l’arborescence atteinte.');
    }
    const before = await this.access.granteesOfRoot((await this.access.rootOf(id, q))!, q);
    let after: Map<string, string>;
    let removed: Map<string, string> = new Map();
    if (parentId === null) {
      after = folder.parentId === null ? before : new Map();
    } else {
      after = await this.access.granteesOfRoot((await this.access.rootOf(parentId, q))!, q);
      if (folder.parentId === null) removed = before;
    }
    const changes: AccessChange[] = [];
    for (const uid of new Set([...before.keys(), ...after.keys()])) {
      const b = before.has(uid);
      const af = after.has(uid);
      if (b !== af) {
        changes.push({
          trustedUserId: uid,
          displayName: (before.get(uid) ?? after.get(uid))!,
          before: b,
          after: af,
        });
      }
    }
    const documents = await q.document.count({
      where: { folderId: { in: tree.map((t) => t.id) } },
    });
    const preview: MovePreview = {
      changes,
      removedGrants: [...removed].map(([trustedUserId, displayName]) => ({
        trustedUserId,
        displayName,
      })),
      movedFolders: tree.length,
      documents,
      requiresConfirmation: removed.size > 0 || changes.some((c) => c.before && !c.after),
    };
    return { folder, preview };
  }

  async movePreview(id: string, parentId: string | null): Promise<MovePreview> {
    return (await this.plan(this.db, id, parentId)).preview;
  }

  async move(id: string, req: FolderMoveRequest, a: Actor): Promise<MovePreview> {
    const preview = await this.db.$transaction(async (tx) => {
      await this.lock(tx);
      const { folder, preview: p } = await this.plan(tx, id, req.parentId);
      if (p.requiresConfirmation && req.confirmLosses !== true) {
        throw conflict(
          'confirmation_required',
          'Ce déplacement supprime des droits : confirmation requise.',
        );
      }
      if (p.removedGrants.length > 0)
        await tx.rootGrant.deleteMany({ where: { rootFolderId: id } });
      const siblings = await tx.folder.findMany({
        where: { parentId: req.parentId, id: { not: id } },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        select: { id: true, position: true },
      });
      const at = Math.min(req.index ?? siblings.length, siblings.length);
      const order = [...siblings.map((s) => s.id)];
      order.splice(at, 0, id);
      await tx.folder.update({
        where: { id },
        data: { parentId: req.parentId, version: { increment: 1 }, updatedAt: this.clock.now() },
      });
      const known = new Map(siblings.map((s) => [s.id, s.position]));
      for (const [i, sid] of order.entries()) {
        if (known.get(sid) !== i)
          await tx.folder.update({ where: { id: sid }, data: { position: i } });
      }
      if (folder.parentId !== req.parentId) {
        const old = await tx.folder.findMany({
          where: { parentId: folder.parentId },
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
          select: { id: true, position: true },
        });
        for (const [i, o] of old.entries()) {
          if (o.position !== i)
            await tx.folder.update({ where: { id: o.id }, data: { position: i } });
        }
      }
      return p;
    });
    await this.audit.record({
      actor: a.ownerId,
      type: 'folder.move',
      result: 'success',
      correlationId: a.correlationId,
      resource: `folder:${id}`,
      metadata: {
        toRoot: req.parentId === null,
        removedGrants: preview.removedGrants.length,
        accessChanges: preview.changes.length,
      },
    });
    return preview;
  }
}
