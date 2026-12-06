import type { Readable } from 'node:stream';
import type {
  ArchiveCopyView,
  ArchiveView,
  CopyStatus,
  DestinationView,
  RecipeDefinition,
} from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import type { Keyring } from '../../../shared/keyring.js';
import { AppError, conflict, notFound, validation } from '../../../shared/errors.js';
import type { AgentService } from '../../agents/application/agent.service.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import { type AgentOpsPort, OpError } from './agent-ops.js';
import { keyContext } from './job.engine.js';
import type { Actor } from './recipe.service.js';

const RANGE = /^bytes=(?:\d+-\d*|-\d+)$/;
const REVERIFY_MS = 24 * 3_600_000;

export interface OpenedArchive {
  name: string;
  size: number;
  range: { start: number; end: number } | null;
  stream: Readable;
}

/** Traduit un échec d'agent en erreur d'API stable (jamais de détail brut de l'agent). */
export function apiError(e: unknown): AppError {
  const code = e instanceof OpError ? e.code : 'internal';
  const map: Record<string, [number, string, string]> = {
    not_found: [404, 'not_found', 'Ressource introuvable.'],
    forbidden_path: [404, 'not_found', 'Ressource introuvable.'],
    range_not_satisfiable: [416, 'range_not_satisfiable', 'Plage demandée non satisfaisante.'],
    resource_unavailable: [503, 'agent_unavailable', 'La destination est indisponible.'],
    agent_unavailable: [503, 'agent_unavailable', 'L’agent est indisponible.'],
    timeout: [504, 'agent_timeout', 'L’agent n’a pas répondu à temps.'],
  };
  const [status, c, msg] = map[code] ?? [502, 'agent_error', 'Réponse inattendue de l’agent.'];
  return new AppError(status, c, msg);
}

type CopyRow = {
  id: string;
  status: string;
  verifiedAt: Date | null;
  destination: { id: string; name: string; resourceId: string; agentId: string };
};

export class ArchiveService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly keyring: Keyring,
    private readonly agents: AgentService,
    private readonly ops: AgentOpsPort,
    private readonly audit: AuditService,
  ) {}

  private record(
    a: Actor,
    type: string,
    resource: string,
    result: 'success' | 'failure' = 'success',
  ) {
    return this.audit.record({
      actor: a.ownerId,
      type,
      result,
      correlationId: a.correlationId,
      resource,
    });
  }

  // ===== Destinations =====

  private destView(
    d: { id: string; name: string; agentId: string; resourceId: string },
    agent: { name: string; resources: { resourceId: string; label: string; available: boolean }[] },
  ): DestinationView {
    const res = agent.resources.find((r) => r.resourceId === d.resourceId);
    return {
      id: d.id,
      name: d.name,
      agentId: d.agentId,
      agentName: agent.name,
      resourceId: d.resourceId,
      resourceLabel: res?.label ?? d.resourceId,
      available: res?.available ?? false,
    };
  }

  async destinations(): Promise<DestinationView[]> {
    const rows = await this.db.destination.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      include: { agent: { include: { resources: true } } },
    });
    return rows.map((d) => this.destView(d, d.agent));
  }

  async createDestination(
    input: { name: string; agentId: string; resourceId: string },
    a: Actor,
  ): Promise<DestinationView> {
    const agent = await this.db.agent.findUnique({
      where: { id: input.agentId },
      include: { resources: true },
    });
    if (!agent || agent.revokedAt) throw validation('Agent inconnu ou révoqué.');
    if (!agent.resources.some((r) => r.resourceId === input.resourceId && r.kind === 'archives')) {
      throw validation('Destination de sauvegarde non déclarée par cet agent.');
    }
    const row = await this.db.destination.create({
      data: { name: input.name.trim(), agentId: input.agentId, resourceId: input.resourceId },
    });
    await this.record(a, 'destination.created', `destination:${row.id}`);
    return this.destView(row, agent);
  }

  async removeDestination(id: string, a: Actor): Promise<void> {
    const d = await this.db.destination.findUnique({ where: { id } });
    if (!d) throw notFound();
    if (await this.db.archiveCopy.count({ where: { destinationId: id } })) {
      throw conflict('destination_in_use', 'Des archives sont conservées sur cette destination.');
    }
    const recipes = await this.db.recipe.findMany({ where: { agentId: d.agentId } });
    if (
      recipes.some((r) => (r.definition as unknown as RecipeDefinition).destinationIds.includes(id))
    ) {
      throw conflict('destination_in_use', 'Une recette utilise cette destination.');
    }
    await this.db.destination.delete({ where: { id } });
    await this.record(a, 'destination.deleted', `destination:${id}`);
  }

  // ===== Archives =====

  private copyView(c: CopyRow): ArchiveCopyView {
    return {
      id: c.id,
      destinationId: c.destination.id,
      destinationName: c.destination.name,
      status: c.status as CopyStatus,
      verifiedAt: c.verifiedAt?.toISOString() ?? null,
    };
  }

  private readonly include = {
    recipe: { select: { name: true, agentId: true } },
    job: { select: { recipeVersion: true } },
    copies: { include: { destination: true }, orderBy: { id: 'asc' } },
  } as const;

  private async view(a: {
    id: string;
    recipeId: string;
    folderId: string;
    jobId: string;
    name: string;
    bytes: bigint;
    sha256: string;
    encrypted: boolean;
    protected: boolean;
    createdAt: Date;
    recipe: { name: string };
    job: { recipeVersion: number };
    copies: CopyRow[];
  }): Promise<ArchiveView> {
    return {
      id: a.id,
      recipeId: a.recipeId,
      recipeName: a.recipe.name,
      folderId: a.folderId,
      jobId: a.jobId,
      name: a.name,
      bytes: Number(a.bytes),
      sha256: a.sha256,
      encrypted: a.encrypted,
      protected: a.protected,
      sharingAllowed: await this.sharingAllowed(a.recipeId, a.job.recipeVersion),
      createdAt: a.createdAt.toISOString(),
      copies: a.copies.map((c) => this.copyView(c)),
    };
  }

  /** Le partage est une décision de la version de recette qui a produit l'archive. */
  async sharingAllowed(recipeId: string, version: number): Promise<boolean> {
    const ver = await this.db.recipeVersion.findUnique({
      where: { recipeId_version: { recipeId, version } },
    });
    return (ver?.definition as unknown as RecipeDefinition | undefined)?.allowSharing === true;
  }

  async forFolder(folderId: string): Promise<ArchiveView[]> {
    const rows = await this.db.archive.findMany({
      where: { folderId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
      include: this.include,
    });
    return Promise.all(rows.map((r) => this.view(r)));
  }

  async get(id: string): Promise<ArchiveView> {
    const r = await this.db.archive.findUnique({ where: { id }, include: this.include });
    if (!r) throw notFound();
    return this.view(r);
  }

  async setProtected(id: string, value: boolean, a: Actor): Promise<ArchiveView> {
    if (
      (await this.db.archive.updateMany({ where: { id }, data: { protected: value } })).count !== 1
    ) {
      throw notFound();
    }
    await this.record(a, value ? 'archive.protected' : 'archive.unprotected', `archive:${id}`);
    return this.get(id);
  }

  private agentOnline(agent: {
    id: string;
    name: string;
    revokedAt: Date | null;
    lastSeenAt: Date | null;
    enrolledAt: Date | null;
  }) {
    return !agent.revokedAt && this.agents.statusOf(agent) === 'online';
  }

  /** Contrôle d'intégrité : chaque copie est relue et comparée à l'empreinte enregistrée. */
  async verify(id: string, a: Actor): Promise<ArchiveView> {
    const arch = await this.db.archive.findUnique({ where: { id }, include: this.include });
    if (!arch) throw notFound();
    const result = await this.verifyCopies(arch);
    await this.record(a, 'archive.verified', `archive:${id}`, result ? 'success' : 'failure');
    return this.get(id);
  }

  /** Retourne vrai si toutes les copies présentes sont conformes. */
  private async verifyCopies(arch: {
    name: string;
    sha256: string;
    recipe: { agentId: string };
    copies: CopyRow[];
  }): Promise<boolean> {
    const agent = await this.db.agent.findUniqueOrThrow({ where: { id: arch.recipe.agentId } });
    let allOk = true;
    for (const c of arch.copies) {
      if (c.status === 'DELETED') continue;
      let status: CopyStatus;
      if (!this.agentOnline(agent)) {
        status = 'UNREACHABLE';
      } else {
        try {
          const r = await this.ops.verify(
            arch.recipe.agentId,
            c.destination.resourceId,
            arch.name,
            arch.sha256,
          );
          status = !r.present ? 'MISSING' : r.match ? 'OK' : 'CORRUPT';
        } catch {
          status = 'UNREACHABLE';
        }
      }
      if (status !== 'OK') allOk = false;
      await this.db.archiveCopy.update({
        where: { id: c.id },
        data: {
          status,
          ...(status === 'UNREACHABLE' ? {} : { verifiedAt: this.clock.now() }),
        },
      });
    }
    return allOk;
  }

  /** Vérifie les copies non contrôlées depuis 24 h (agent joignable) ; retourne le nombre d'archives contrôlées. */
  async verifyDue(limit = 3): Promise<number> {
    const before = new Date(this.clock.now().getTime() - REVERIFY_MS);
    const due = await this.db.archive.findMany({
      where: {
        copies: {
          some: {
            status: { not: 'DELETED' },
            OR: [{ verifiedAt: null }, { verifiedAt: { lt: before } }],
          },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
      include: this.include,
    });
    const ctx = { ownerId: 'system', correlationId: `verify-${this.clock.now().getTime()}` };
    let n = 0;
    for (const arch of due) {
      const ok = await this.verifyCopies(arch);
      await this.record(ctx, 'archive.verified', `archive:${arch.id}`, ok ? 'success' : 'failure');
      n += 1;
    }
    return n;
  }

  async remove(id: string, a: Actor): Promise<void> {
    const arch = await this.db.archive.findUnique({ where: { id }, include: this.include });
    if (!arch) throw notFound();
    if (arch.protected) throw conflict('archive_protected', 'Cette archive est protégée.');
    const agent = await this.db.agent.findUniqueOrThrow({ where: { id: arch.recipe.agentId } });
    for (const c of arch.copies) {
      if (c.status === 'DELETED') continue;
      if (!this.agentOnline(agent)) {
        throw new AppError(
          503,
          'agent_unavailable',
          'L’agent est indisponible : suppression impossible.',
        );
      }
      try {
        await this.ops.remove(arch.recipe.agentId, c.destination.resourceId, arch.name);
      } catch (e) {
        throw apiError(e);
      }
    }
    await this.db.archive.delete({ where: { id } });
    await this.record(a, 'archive.deleted', `archive:${id}`);
  }

  /** Clé de déchiffrement (sur demande, après ré-authentification) : jamais journalisée. */
  async key(id: string, a: Actor): Promise<string> {
    const arch = await this.db.archive.findUnique({ where: { id } });
    if (!arch) throw notFound();
    if (!arch.keySealed) throw conflict('not_encrypted', 'Cette archive n’est pas chiffrée.');
    await this.record(a, 'archive.key_exported', `archive:${id}`);
    return this.keyring.open(arch.keySealed, keyContext(arch.jobId));
  }

  /**
   * Ouvre une copie valide en lecture (flux depuis l'agent). `auditType` distingue le téléchargement par
   * l'administrateur du téléchargement par lien de partage ; un téléchargement partiel n'est tracé qu'au début.
   */
  async open(
    id: string,
    opts: { copyId?: string; range?: string | undefined; signal?: AbortSignal | undefined },
    a: Actor,
    auditType = 'archive.downloaded',
  ): Promise<OpenedArchive> {
    const arch = await this.db.archive.findUnique({ where: { id }, include: this.include });
    if (!arch) throw notFound();
    if (opts.range !== undefined && !RANGE.test(opts.range.trim())) {
      throw new AppError(416, 'range_not_satisfiable', 'Plage demandée non satisfaisante.');
    }
    const copy = arch.copies.find(
      (c) => c.status === 'OK' && (!opts.copyId || c.id === opts.copyId),
    );
    if (!copy) throw conflict('no_valid_copy', 'Aucune copie valide de cette archive.');
    const agent = await this.db.agent.findUniqueOrThrow({ where: { id: arch.recipe.agentId } });
    if (!this.agentOnline(agent)) {
      throw new AppError(503, 'agent_unavailable', `L’agent « ${agent.name} » est indisponible.`);
    }
    let s;
    try {
      s = await this.ops.openArchive(
        arch.recipe.agentId,
        copy.destination.resourceId,
        arch.name,
        opts.range?.trim(),
        opts.signal,
      );
    } catch (e) {
      throw apiError(e);
    }
    const partial = opts.range !== undefined;
    // Début d'un téléchargement tracé une fois ; ni les reprises, ni la sonde d'un octet du navigateur.
    if (!partial || (s.start === 0 && s.end > 0)) await this.record(a, auditType, `archive:${id}`);
    return {
      name: arch.name,
      size: s.size,
      range: partial ? { start: s.start, end: s.end } : null,
      stream: s.body,
    };
  }
}
