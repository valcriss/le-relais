import { randomUUID } from 'node:crypto';
import type {
  JobStatus,
  JobStepView,
  JobView,
  RecipeDefinition,
  RecipeInput,
  RecipeView,
  StepStatus,
} from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { AppError, conflict, notFound, validation } from '../../../shared/errors.js';
import type { AgentService } from '../../agents/application/agent.service.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import { isDisruptive, normalizeDefinition } from '../domain/definition.js';
import { planSteps } from '../domain/plan.js';
import type { JobEngine, RunContext } from './job.engine.js';

export interface Actor {
  ownerId: string;
  correlationId: string;
}

const ACTIVE: JobStatus[] = ['QUEUED', 'RUNNING'];
export const SYSTEM_ACTOR = 'system';

interface RecipeRow {
  id: string;
  folderId: string;
  name: string;
  agentId: string;
  version: number;
  definition: unknown;
  enabled: boolean;
  lastRunAt: Date | null;
  nextRunAt: Date | null;
  updatedAt: Date;
  agent: {
    name: string;
    resources: { resourceId: string; kind: string; disruptive: boolean }[];
  };
}

export class RecipeService {
  private readonly inflight = new Set<Promise<void>>();

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly agents: AgentService,
    private readonly engine: JobEngine,
    private readonly audit: AuditService,
    /** Verrouillage d'urgence actif : aucune exécution, manuelle ou planifiée, ne démarre. */
    private readonly lockedDown: () => Promise<boolean>,
  ) {}

  /** Attend la fin des exécutions lancées (arrêt propre, tests). */
  async idle(): Promise<void> {
    while (this.inflight.size > 0) await Promise.allSettled([...this.inflight]);
  }

  private record(a: Actor, type: string, resource: string) {
    return this.audit.record({
      actor: a.ownerId,
      type,
      result: 'success',
      correlationId: a.correlationId,
      resource,
    });
  }

  private resourcesOf(r: RecipeRow['agent']) {
    return r.resources.map((x) => ({ id: x.resourceId, kind: x.kind, disruptive: x.disruptive }));
  }

  private view(r: RecipeRow): RecipeView {
    const def = r.definition as unknown as RecipeDefinition;
    return {
      id: r.id,
      folderId: r.folderId,
      name: r.name,
      agentId: r.agentId,
      agentName: r.agent.name,
      version: r.version,
      definition: def,
      disruptive: isDisruptive(def, this.resourcesOf(r.agent)),
      enabled: r.enabled,
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      nextRunAt: r.nextRunAt?.toISOString() ?? null,
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  private nextRun(def: RecipeDefinition): Date | null {
    return def.everyHours === null
      ? null
      : new Date(this.clock.now().getTime() + def.everyHours * 3_600_000);
  }

  private async context(agentId: string, def: RecipeDefinition) {
    const agent = await this.db.agent.findUnique({
      where: { id: agentId },
      include: { resources: true },
    });
    if (!agent || agent.revokedAt) throw validation('Agent inconnu ou révoqué.');
    const destinations = await this.db.destination.findMany({
      where: { id: { in: def.destinationIds } },
    });
    return normalizeDefinition(def, {
      agentId,
      resources: this.resourcesOf(agent),
      destinations: destinations.map((d) => ({ id: d.id, agentId: d.agentId })),
    });
  }

  private readonly include = { agent: { include: { resources: true } } } as const;

  async forFolder(folderId: string): Promise<RecipeView[]> {
    const rows = await this.db.recipe.findMany({
      where: { folderId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      include: this.include,
    });
    return rows.map((r) => this.view(r));
  }

  async get(id: string): Promise<RecipeView> {
    const r = await this.db.recipe.findUnique({ where: { id }, include: this.include });
    if (!r) throw notFound();
    return this.view(r);
  }

  async create(folderId: string, input: RecipeInput, a: Actor): Promise<RecipeView> {
    if (!(await this.db.folder.findUnique({ where: { id: folderId } }))) throw notFound();
    const def = await this.context(input.agentId, input.definition);
    const name = input.name.trim();
    const row = await this.db.recipe.create({
      data: {
        folderId,
        name,
        agentId: input.agentId,
        definition: def as object,
        nextRunAt: this.nextRun(def),
        updatedAt: this.clock.now(),
        versions: { create: { version: 1, name, definition: def as object } },
      },
      include: this.include,
    });
    await this.record(a, 'recipe.created', `recipe:${row.id}`);
    return this.view(row);
  }

  async update(
    id: string,
    input: { name: string; definition: RecipeDefinition },
    a: Actor,
  ): Promise<RecipeView> {
    const cur = await this.db.recipe.findUnique({ where: { id } });
    if (!cur) throw notFound();
    const def = await this.context(cur.agentId, input.definition);
    const name = input.name.trim();
    const version = cur.version + 1;
    const [row] = await this.db.$transaction([
      this.db.recipe.update({
        where: { id },
        data: {
          name,
          version,
          definition: def as object,
          nextRunAt: this.nextRun(def),
          updatedAt: this.clock.now(),
        },
        include: this.include,
      }),
      this.db.recipeVersion.create({
        data: { recipeId: id, version, name, definition: def as object },
      }),
    ]);
    await this.record(a, 'recipe.updated', `recipe:${id}`);
    return this.view(row);
  }

  async remove(id: string, a: Actor): Promise<void> {
    if (!(await this.db.recipe.findUnique({ where: { id } }))) throw notFound();
    if (await this.db.job.count({ where: { recipeId: id, status: { in: ACTIVE } } })) {
      throw conflict('recipe_running', 'Une exécution de cette recette est en cours.');
    }
    // Supprimer la recette détruirait la trace des archives restées sur les destinations.
    if (await this.db.archive.count({ where: { recipeId: id } })) {
      throw conflict('recipe_has_archives', 'Supprimez d’abord les archives de cette recette.');
    }
    await this.db.recipe.delete({ where: { id } });
    await this.record(a, 'recipe.deleted', `recipe:${id}`);
  }

  // ===== Exécutions =====

  private stepView(s: {
    position: number;
    kind: string;
    label: string;
    status: string;
    startedAt: Date | null;
    finishedAt: Date | null;
    detail: unknown;
  }): JobStepView {
    return {
      position: s.position,
      kind: s.kind,
      label: s.label,
      status: s.status as StepStatus,
      startedAt: s.startedAt?.toISOString() ?? null,
      finishedAt: s.finishedAt?.toISOString() ?? null,
      detail: s.detail as Record<string, unknown>,
    };
  }

  private jobView(j: {
    id: string;
    recipeId: string;
    recipeVersion: number;
    status: string;
    trigger: string;
    cancelRequested: boolean;
    errorCode: string | null;
    createdAt: Date;
    startedAt: Date | null;
    finishedAt: Date | null;
    recipe: { name: string };
    steps: Parameters<RecipeService['stepView']>[0][];
    archive: { id: string } | null;
  }): JobView {
    return {
      id: j.id,
      recipeId: j.recipeId,
      recipeName: j.recipe.name,
      recipeVersion: j.recipeVersion,
      status: j.status as JobStatus,
      trigger: j.trigger as JobView['trigger'],
      createdAt: j.createdAt.toISOString(),
      startedAt: j.startedAt?.toISOString() ?? null,
      finishedAt: j.finishedAt?.toISOString() ?? null,
      errorCode: j.errorCode,
      cancelRequested: j.cancelRequested,
      steps: j.steps.map((s) => this.stepView(s)),
      archiveId: j.archive?.id ?? null,
    };
  }

  private readonly jobInclude = {
    recipe: { select: { name: true } },
    steps: { orderBy: { position: 'asc' } },
    archive: { select: { id: true } },
  } as const;

  async jobsOf(recipeId: string, limit = 30): Promise<JobView[]> {
    if (!(await this.db.recipe.findUnique({ where: { id: recipeId } }))) throw notFound();
    const rows = await this.db.job.findMany({
      where: { recipeId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      include: this.jobInclude,
    });
    return rows.map((j) => this.jobView(j));
  }

  async job(id: string): Promise<JobView> {
    const j = await this.db.job.findUnique({ where: { id }, include: this.jobInclude });
    if (!j) throw notFound();
    return this.jobView(j);
  }

  /** Crée l'exécution et la lance en arrière-plan : l'appelant suit l'avancement par interrogation. */
  async launch(id: string, trigger: 'manual' | 'schedule', ctx: RunContext): Promise<JobView> {
    const r = await this.db.recipe.findUnique({ where: { id }, include: this.include });
    if (!r) throw notFound();
    if (await this.lockedDown()) {
      throw conflict(
        'locked_down',
        'Le verrouillage d’urgence est actif : aucune sauvegarde ne démarre.',
      );
    }
    const def = r.definition as unknown as RecipeDefinition;
    if (trigger === 'schedule' && isDisruptive(def, this.resourcesOf(r.agent))) {
      throw validation('Une recette perturbante ne se lance jamais automatiquement.');
    }
    const agent = await this.db.agent.findUniqueOrThrow({ where: { id: r.agentId } });
    if (agent.revokedAt || this.agents.statusOf(agent) !== 'online') {
      throw new AppError(503, 'agent_unavailable', `L’agent « ${agent.name} » est indisponible.`);
    }
    const jobId = randomUUID();
    if (!this.engine.reserve(r.agentId, jobId)) {
      throw conflict('agent_busy', 'Une sauvegarde est déjà en cours sur cet agent.');
    }
    try {
      const dests = await this.db.destination.findMany({
        where: { id: { in: def.destinationIds } },
      });
      const names = def.destinationIds.map((d) => dests.find((x) => x.id === d)?.name ?? d);
      await this.db.job.create({
        data: {
          id: jobId,
          recipeId: id,
          recipeVersion: r.version,
          status: 'QUEUED',
          trigger,
          steps: {
            create: planSteps(def, names).map((s, position) => ({
              position,
              kind: s.kind,
              label: s.label,
              status: 'PENDING',
            })),
          },
        },
      });
    } catch (e) {
      this.engine.release(r.agentId);
      throw e;
    }
    const p: Promise<void> = this.engine
      .run(jobId, r.agentId, ctx)
      .finally(() => this.inflight.delete(p));
    this.inflight.add(p);
    return this.job(jobId);
  }

  async cancel(jobId: string, a: Actor): Promise<JobView> {
    const j = await this.db.job.findUnique({ where: { id: jobId } });
    if (!j) throw notFound();
    if (!ACTIVE.includes(j.status as JobStatus)) {
      throw conflict('job_finished', 'Cette exécution est déjà terminée.');
    }
    await this.db.job.update({ where: { id: jobId }, data: { cancelRequested: true } });
    await this.record(a, 'job.cancel_requested', `job:${jobId}`);
    return this.job(jobId);
  }

  // ===== Planification et reprise =====

  /** Lance les recettes planifiées arrivées à échéance (agent joignable et libre) ; retourne le nombre lancé. */
  async tick(): Promise<number> {
    const now = this.clock.now();
    const due = await this.db.recipe.findMany({
      where: { enabled: true, nextRunAt: { lte: now } },
      orderBy: { nextRunAt: 'asc' },
      include: this.include,
    });
    let launched = 0;
    for (const r of due) {
      const def = r.definition as unknown as RecipeDefinition;
      if (def.everyHours === null || isDisruptive(def, this.resourcesOf(r.agent))) continue;
      const ctx = { actor: SYSTEM_ACTOR, correlationId: randomUUID() };
      try {
        await this.launch(r.id, 'schedule', ctx);
      } catch {
        continue; // agent occupé ou indisponible : l'échéance reste due, nouvel essai au prochain passage
      }
      launched += 1;
      await this.db.recipe.update({ where: { id: r.id }, data: { nextRunAt: this.nextRun(def) } });
    }
    return launched;
  }

  /**
   * Au démarrage : toute exécution restée « en cours » (redémarrage de la console) devient INCONNUE — jamais
   * présentée comme réussie. Le rétablissement des commandes perturbantes et le nettoyage sont retentés.
   */
  async recover(): Promise<number> {
    const stale = await this.db.job.findMany({
      where: { status: { in: ACTIVE } },
      include: { recipe: true, steps: true },
    });
    for (const j of stale) {
      const ver = await this.db.recipeVersion.findUniqueOrThrow({
        where: { recipeId_version: { recipeId: j.recipeId, version: j.recipeVersion } },
      });
      const def = ver.definition as unknown as RecipeDefinition;
      const undo = def.steps.flatMap((s, i) => {
        const st = j.steps.find((x) => x.position === i)?.status;
        return s.kind === 'command' && s.undoCommandId && (st === 'RUNNING' || st === 'OK')
          ? [s.undoCommandId]
          : [];
      });
      const now = this.clock.now();
      await this.db.jobStep.updateMany({
        where: { jobId: j.id, status: 'RUNNING' },
        data: { status: 'FAILED', finishedAt: now, detail: { code: 'console_restarted' } },
      });
      await this.db.jobStep.updateMany({
        where: { jobId: j.id, status: 'PENDING' },
        data: { status: 'SKIPPED', finishedAt: now },
      });
      await this.db.job.update({
        where: { id: j.id },
        data: { status: 'UNKNOWN', errorCode: 'console_restarted', finishedAt: now },
      });
      const ctx = { actor: SYSTEM_ACTOR, correlationId: randomUUID() };
      await this.audit.record({
        actor: ctx.actor,
        type: 'job.unknown',
        result: 'failure',
        correlationId: ctx.correlationId,
        resource: `job:${j.id}`,
        metadata: { undoPending: undo.length },
      });
      const p: Promise<void> = this.engine
        .finalize(j.id, j.recipe.agentId, undo, ctx)
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => this.inflight.delete(p));
      this.inflight.add(p);
    }
    return stale.length;
  }
}
