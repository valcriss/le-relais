import type {
  FolderSummary,
  RootGrantsResponse,
  TrustedUserCreateRequest,
  TrustedUserSummary,
} from '@relais/contracts';
import type { Db } from '../../../db.js';
import { conflict, notFound, validation } from '../../../shared/errors.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import type { AccessService } from './access.service.js';
import type { Actor } from './folder.service.js';

/** ACL de racine et profils minimaux de personnes de confiance. Seul l'administrateur gère les ACL. */
export class GrantService {
  constructor(
    private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async listTrusted(): Promise<TrustedUserSummary[]> {
    const rows = await this.db.trustedUser.findMany({
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({ id: r.id, displayName: r.displayName, label: r.label }));
  }

  async createTrusted(input: TrustedUserCreateRequest, a: Actor): Promise<TrustedUserSummary> {
    const row = await this.db.trustedUser.create({
      data: {
        displayName: input.displayName.trim(),
        // Prénom par défaut (utilisé dans les messages) : premier mot du nom, modifiable ensuite.
        firstName: input.displayName.trim().split(/\s+/, 1).join(''),
        label: input.label?.trim() || null,
      },
    });
    await this.audit.record({
      actor: a.ownerId,
      type: 'trusted.create',
      result: 'success',
      correlationId: a.correlationId,
      resource: `trusted:${row.id}`,
    });
    return { id: row.id, displayName: row.displayName, label: row.label };
  }

  async removeTrusted(id: string, a: Actor): Promise<void> {
    const res = await this.db.trustedUser.deleteMany({ where: { id } });
    if (res.count !== 1) throw notFound();
    await this.audit.record({
      actor: a.ownerId,
      type: 'trusted.delete',
      result: 'success',
      correlationId: a.correlationId,
      resource: `trusted:${id}`,
    });
  }

  private async assertRoot(rootId: string): Promise<void> {
    const f = await this.db.folder.findUnique({
      where: { id: rootId },
      select: { parentId: true },
    });
    if (!f) throw notFound();
    if (f.parentId !== null) {
      throw conflict('not_a_root', 'Les droits ne s’attribuent qu’à un dossier racine.');
    }
  }

  async grantsOf(rootId: string): Promise<RootGrantsResponse> {
    await this.assertRoot(rootId);
    const rows = await this.db.rootGrant.findMany({
      where: { rootFolderId: rootId },
      select: { trustedUserId: true },
      orderBy: { trustedUserId: 'asc' },
    });
    return { rootId, trustedUserIds: rows.map((r) => r.trustedUserId) };
  }

  /** Remplace l'ensemble des ACL d'une racine ; les descendants héritent exclusivement de cette racine. */
  async setGrants(rootId: string, trustedUserIds: string[], a: Actor): Promise<RootGrantsResponse> {
    await this.assertRoot(rootId);
    const wanted = [...new Set(trustedUserIds)];
    const known = await this.db.trustedUser.count({ where: { id: { in: wanted } } });
    if (known !== wanted.length) throw validation('Personne de confiance inconnue.');
    const { added, removed } = await this.db.$transaction(async (tx) => {
      const current = (await tx.rootGrant.findMany({ where: { rootFolderId: rootId } })).map(
        (g) => g.trustedUserId,
      );
      const toAdd = wanted.filter((w) => !current.includes(w));
      const toRemove = current.filter((c) => !wanted.includes(c));
      await tx.rootGrant.deleteMany({
        where: { rootFolderId: rootId, trustedUserId: { in: toRemove } },
      });
      await tx.rootGrant.createMany({
        data: toAdd.map((trustedUserId) => ({ trustedUserId, rootFolderId: rootId })),
      });
      return { added: toAdd.length, removed: toRemove.length };
    });
    await this.audit.record({
      actor: a.ownerId,
      type: 'acl.update',
      result: 'success',
      correlationId: a.correlationId,
      resource: `folder:${rootId}`,
      metadata: { added, removed },
    });
    return this.grantsOf(rootId);
  }

  /** Aperçu exact, en lecture seule, de ce que voit une personne de confiance (noms des seuls dossiers autorisés). */
  async previewFor(trustedUserId: string): Promise<FolderSummary[]> {
    if (
      !(await this.db.trustedUser.findUnique({
        where: { id: trustedUserId },
        select: { id: true },
      }))
    ) {
      throw notFound();
    }
    return this.access.listFolders({ kind: 'trusted', trustedUserId }, { limit: 500 });
  }
}
