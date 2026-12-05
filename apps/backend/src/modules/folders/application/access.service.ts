import type { FolderSummary } from '@relais/contracts';
import type { Db } from '../../../db.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { notFound } from '../../../shared/errors.js';

/** Qui agit : l'administrateur (tous les droits) ou une personne de confiance (ACL de racine uniquement). */
export type Subject = { kind: 'owner' } | { kind: 'trusted'; trustedUserId: string };

export const OWNER: Subject = { kind: 'owner' };

/** Client Prisma ou transaction : les requêtes d'arbre s'exécutent aussi dans les transactions. */
export type Q = Prisma.TransactionClient;

export const MAX_DEPTH = 20;

/** Caractère d'échappement LIKE choisi pour ne pas dépendre des règles de guillemets des chaînes. */
const escapeLike = (s: string) => s.replace(/[!%_]/g, (c) => `!${c}`);

/**
 * Politique d'accès aux dossiers (ADR 0003, docs/08). Refus par défaut : une personne de confiance ne voit
 * un dossier que si une ACL existe sur SA RACINE, résolue côté serveur depuis l'identifiant du dossier ;
 * aucun identifiant de racine fourni par le client n'est jamais utilisé. L'accès est évalué à chaque
 * requête depuis la base : une révocation ou un déplacement prend effet immédiatement.
 */
export class AccessService {
  constructor(private readonly db: Db) {}

  /** Racine du dossier (lui-même s'il est racine) ; null si le dossier n'existe pas. */
  async rootOf(folderId: string, q: Q = this.db): Promise<string | null> {
    const rows = await q.$queryRaw<{ id: string }[]>(Prisma.sql`
      WITH RECURSIVE up AS (
        SELECT id, "parentId", 0 AS depth FROM "Folder" WHERE id = ${folderId}
        UNION ALL
        SELECT f.id, f."parentId", up.depth + 1 FROM "Folder" f JOIN up ON f.id = up."parentId"
      )
      SELECT id FROM up WHERE "parentId" IS NULL`);
    return rows[0]?.id ?? null;
  }

  async canRead(subject: Subject, folderId: string): Promise<boolean> {
    const root = await this.rootOf(folderId);
    if (!root) return false;
    if (subject.kind === 'owner') return true;
    const grant = await this.db.rootGrant.findUnique({
      where: {
        trustedUserId_rootFolderId: { trustedUserId: subject.trustedUserId, rootFolderId: root },
      },
      select: { id: true },
    });
    return grant !== null;
  }

  /** Refus indiscernible d'une absence (404) : aucun nom ni métadonnée d'un dossier interdit ne fuit. */
  async assertRead(subject: Subject, folderId: string): Promise<void> {
    if (!(await this.canRead(subject, folderId))) throw notFound();
  }

  /** Dossiers visibles, filtrés par l'ACL dans la requête SQL (listes, recherche, compteurs). */
  async listFolders(
    subject: Subject,
    opts: { search?: string; limit?: number; offset?: number } = {},
  ): Promise<FolderSummary[]> {
    const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
    const offset = Math.max(opts.offset ?? 0, 0);
    const like = opts.search ? `%${escapeLike(opts.search.trim())}%` : null;
    const scope =
      subject.kind === 'owner'
        ? Prisma.sql`TRUE`
        : Prisma.sql`f.id IN (${this.visibleIdsSql(subject.trustedUserId)})`;
    const filter = like ? Prisma.sql`AND f.name ILIKE ${like} ESCAPE '!'` : Prisma.empty;
    const rows = await this.db.$queryRaw<
      {
        id: string;
        parentId: string | null;
        template: FolderSummary['template'];
        name: string;
        icon: string;
        position: number;
        priority: FolderSummary['priority'];
      }[]
    >(Prisma.sql`
      SELECT f.id, f."parentId", f.template, f.name, f.icon, f.position, f.priority
      FROM "Folder" f
      WHERE ${scope} ${filter}
      ORDER BY f."parentId" NULLS FIRST, f.position, f.id
      LIMIT ${limit} OFFSET ${offset}`);
    return rows;
  }

  private visibleIdsSql(trustedUserId: string): Prisma.Sql {
    return Prisma.sql`
      WITH RECURSIVE down AS (
        SELECT g."rootFolderId" AS id FROM "RootGrant" g WHERE g."trustedUserId" = ${trustedUserId}
        UNION ALL
        SELECT c.id FROM "Folder" c JOIN down ON c."parentId" = down.id
      )
      SELECT id FROM down`;
  }

  /** Identifiants de tous les dossiers lisibles par la personne (racines accordées et descendants). */
  async visibleFolderIds(trustedUserId: string): Promise<string[]> {
    const rows = await this.db.$queryRaw<{ id: string }[]>(this.visibleIdsSql(trustedUserId));
    return rows.map((r) => r.id);
  }

  /** Personnes ayant accès à une racine. */
  async granteesOfRoot(rootId: string, q: Q = this.db): Promise<Map<string, string>> {
    const rows = await q.rootGrant.findMany({
      where: { rootFolderId: rootId },
      include: { trustedUser: { select: { displayName: true } } },
    });
    return new Map(rows.map((r) => [r.trustedUserId, r.trustedUser.displayName]));
  }
}
