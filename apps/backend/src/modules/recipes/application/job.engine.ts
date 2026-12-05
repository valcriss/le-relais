import { randomBytes } from 'node:crypto';
import type { JobStatus, RecipeDefinition, StepStatus } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import type { Keyring } from '../../../shared/keyring.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import { archiveName } from '../domain/definition.js';
import { type AgentOpsPort, type BuildEntry, OpError } from './agent-ops.js';

export interface RunContext {
  /** Identité enregistrée dans l'audit (propriétaire, ou « system » pour une exécution planifiée). */
  actor: string;
  correlationId: string;
}

export interface EngineDeps {
  db: Db;
  clock: Clock;
  keyring: Keyring;
  ops: AgentOpsPort;
  audit: AuditService;
  /** Vrai pendant un plan de continuité actif : la rétention (suppression d'archives) est alors suspendue. */
  continuityActive: () => Promise<boolean>;
}

class Canceled extends Error {}

const codeOf = (e: unknown): string => (e instanceof OpError ? e.code : 'internal');
const detailOf = (e: unknown): Record<string, unknown> => (e instanceof OpError ? e.detail : {});

/** Clé de contexte de scellement de la clé d'une archive (liée à l'exécution : une clé copiée ailleurs ne s'ouvre pas). */
export const keyContext = (jobId: string) => `archive-key:${jobId}`;

/**
 * Moteur d'exécution des recettes. Le courtier d'ordres est en mémoire : le moteur vit donc dans le processus de la
 * console. Une seule exécution à la fois par agent. L'état est persisté en base à chaque transition. La
 * finalisation (rétablissement des commandes perturbantes, nettoyage du répertoire de travail) est TOUJOURS tentée,
 * même après un échec ou une annulation. L'annulation est coopérative : elle prend effet entre deux étapes.
 */
export class JobEngine {
  private readonly active = new Map<string, string>();

  constructor(private readonly d: EngineDeps) {}

  /** Réserve l'agent pour une exécution ; faux s'il en exécute déjà une. */
  reserve(agentId: string, jobId: string): boolean {
    if (this.active.has(agentId)) return false;
    this.active.set(agentId, jobId);
    return true;
  }

  release(agentId: string): void {
    this.active.delete(agentId);
  }

  private async setStep(
    jobId: string,
    position: number,
    status: StepStatus,
    detail?: Record<string, unknown>,
  ) {
    const now = this.d.clock.now();
    await this.d.db.jobStep.update({
      where: { jobId_position: { jobId, position } },
      data: {
        status,
        ...(status === 'RUNNING' ? { startedAt: now } : { finishedAt: now }),
        ...(detail ? { detail: detail as object } : {}),
      },
    });
  }

  private async ensureNotCanceled(jobId: string) {
    const j = await this.d.db.job.findUniqueOrThrow({ where: { id: jobId } });
    if (j.cancelRequested) throw new Canceled();
  }

  /** Exécute une étape : transitions persistées, annulation vérifiée avant de commencer. */
  private async exec(
    jobId: string,
    position: number,
    work: () => Promise<Record<string, unknown>>,
  ): Promise<void> {
    await this.ensureNotCanceled(jobId);
    await this.setStep(jobId, position, 'RUNNING');
    try {
      await this.setStep(jobId, position, 'OK', await work());
    } catch (e) {
      await this.setStep(jobId, position, 'FAILED', { code: codeOf(e), ...detailOf(e) });
      throw e;
    }
  }

  /** Lance l'exécution (l'agent doit avoir été réservé) ; ne rejette jamais. */
  async run(jobId: string, agentId: string, ctx: RunContext): Promise<void> {
    try {
      await this.execute(jobId, ctx);
    } catch (e) {
      // Défaillance interne du moteur lui-même : l'exécution n'est pas laissée « en cours ».
      await this.d.db.job.update({
        where: { id: jobId },
        data: { status: 'FAILED', errorCode: codeOf(e), finishedAt: this.d.clock.now() },
      });
    } finally {
      this.release(agentId);
    }
  }

  private async execute(jobId: string, ctx: RunContext): Promise<void> {
    const { db, ops, keyring, audit, clock } = this.d;
    const job = await db.job.findUniqueOrThrow({ where: { id: jobId }, include: { recipe: true } });
    const ver = await db.recipeVersion.findUniqueOrThrow({
      where: { recipeId_version: { recipeId: job.recipeId, version: job.recipeVersion } },
    });
    const def = ver.definition as unknown as RecipeDefinition;
    const agentId = job.recipe.agentId;
    const dests = await db.destination.findMany({ where: { id: { in: def.destinationIds } } });
    await db.job.update({
      where: { id: jobId },
      data: { status: 'RUNNING', startedAt: clock.now() },
    });
    await audit.record({
      actor: ctx.actor,
      type: 'job.started',
      result: 'success',
      correlationId: ctx.correlationId,
      resource: `job:${jobId}`,
      metadata: { recipe: job.recipeId, trigger: job.trigger },
    });

    const entries: BuildEntry[] = [];
    const undo: string[] = [];
    let status: JobStatus = 'SUCCEEDED';
    let errorCode: string | null = null;
    let archiveId: string | null = null;
    let pos = 0;
    try {
      if (dests.length !== def.destinationIds.length) throw new OpError('destination_missing');
      for (const s of def.steps) {
        const i = pos++;
        if (s.kind === 'files') {
          const out = `s${i + 1}.tar.gz`;
          await this.exec(jobId, i, async () => {
            const a = await ops.packFiles(agentId, s.resourceId, s.path, jobId, out, s.exclude);
            entries.push({ name: `files/${i + 1}-${s.resourceId}.tar.gz`, stage: out });
            return { bytes: a.bytes, files: a.files };
          });
        } else {
          const out = `s${i + 1}.out`;
          // Le rétablissement est empilé AVANT l'exécution : un arrêt partiellement réussi est aussi rétabli.
          if (s.undoCommandId) undo.push(s.undoCommandId);
          await this.exec(jobId, i, async () => {
            const r = await ops.runCommand(agentId, s.commandId, jobId, out);
            if (r.exitCode !== 0) {
              throw new OpError('command_failed', {
                exitCode: r.exitCode,
                stderrTail: r.stderrTail,
              });
            }
            if (r.artifact) {
              entries.push({ name: `commands/${i + 1}-${s.commandId}.out`, stage: out });
            }
            return { bytes: r.bytes, durationMs: r.durationMs };
          });
        }
      }
      const name = archiveName(job.recipe.name, clock.now(), jobId);
      const key = def.encrypt ? randomBytes(32) : null;
      let built: Awaited<ReturnType<AgentOpsPort['build']>> | undefined;
      await this.exec(jobId, pos++, async () => {
        built = await ops.build(
          agentId,
          jobId,
          name,
          entries,
          {
            format: 'relais-archive/1',
            recipe: { id: job.recipeId, name: job.recipe.name, version: job.recipeVersion },
            job: jobId,
            createdAt: clock.now().toISOString(),
            encrypted: def.encrypt,
            steps: def.steps.map((s) =>
              s.kind === 'files'
                ? { kind: s.kind, resource: s.resourceId, path: s.path }
                : { kind: s.kind, command: s.commandId },
            ),
          },
          key?.toString('base64'),
        );
        return { bytes: built.bytes, files: built.files, name: built.name };
      });
      const archive = built!;
      archiveId = (
        await db.archive.create({
          data: {
            recipeId: job.recipeId,
            jobId,
            folderId: job.recipe.folderId,
            name: archive.name,
            bytes: BigInt(archive.bytes),
            sha256: archive.sha256,
            encrypted: def.encrypt,
            keySealed: key ? keyring.seal(key.toString('base64'), keyContext(jobId)) : null,
          },
        })
      ).id;
      for (const d of dests) {
        const i = pos++;
        try {
          await this.exec(jobId, i, async () => {
            const put = await ops.put(
              agentId,
              d.resourceId,
              jobId,
              archive.name,
              archive.name,
              archive.sha256,
            );
            const check = await ops.verify(agentId, d.resourceId, archive.name, archive.sha256);
            if (!check.present || !check.match) throw new OpError('integrity_failed');
            await db.archiveCopy.create({
              data: {
                archiveId: archiveId!,
                destinationId: d.id,
                status: 'OK',
                verifiedAt: clock.now(),
              },
            });
            return { bytes: put.bytes };
          });
        } catch (e) {
          if (e instanceof Canceled) throw e;
          // Une destination en échec n'empêche pas les autres : l'exécution sera marquée en échec.
          errorCode ??= 'deposit_failed';
        }
      }
      if (errorCode) status = 'FAILED';
    } catch (e) {
      status = e instanceof Canceled ? 'CANCELED' : 'FAILED';
      errorCode = e instanceof Canceled ? null : codeOf(e);
    }
    // Aucune copie valide (échec ou annulation avant dépôt) : une archive sans copie n'existe pas.
    if (archiveId && (await db.archiveCopy.count({ where: { archiveId } })) === 0) {
      await db.archive.delete({ where: { id: archiveId } });
      archiveId = null;
      if (status !== 'CANCELED') {
        errorCode ??= 'deposit_failed';
        status = 'FAILED';
      }
    }
    await db.jobStep.updateMany({
      where: { jobId, status: 'PENDING' },
      data: { status: 'SKIPPED', finishedAt: clock.now() },
    });

    // ----- Finalisation : toujours tentée, jamais interrompue par l'annulation -----
    const undone = await this.finalize(jobId, agentId, undo, ctx);
    if (!undone) {
      errorCode ??= 'undo_failed';
      if (status === 'SUCCEEDED') status = 'FAILED';
    }
    await db.job.update({
      where: { id: jobId },
      data: { status, errorCode, finishedAt: clock.now() },
    });
    await db.recipe.update({ where: { id: job.recipeId }, data: { lastRunAt: clock.now() } });
    await audit.record({
      actor: ctx.actor,
      type: 'job.finished',
      result: status === 'SUCCEEDED' ? 'success' : 'failure',
      correlationId: ctx.correlationId,
      resource: `job:${jobId}`,
      metadata: {
        status,
        ...(errorCode ? { errorCode } : {}),
        ...(archiveId ? { archiveId } : {}),
      },
    });
    if (status === 'SUCCEEDED') await this.retain(job.recipeId, def.keepLast, ctx);
  }

  /**
   * Rétablit les commandes perturbantes (ordre inverse) puis nettoie le répertoire de travail de l'agent.
   * Retourne faux si un rétablissement a échoué : un service peut être resté arrêté, l'administrateur est alerté
   * par l'état de l'exécution et l'audit.
   */
  async finalize(
    jobId: string,
    agentId: string,
    undo: string[],
    ctx: RunContext,
  ): Promise<boolean> {
    const { db, ops, audit } = this.d;
    let ok = true;
    for (const commandId of [...undo].reverse()) {
      const last = await db.jobStep.aggregate({ where: { jobId }, _max: { position: true } });
      const position = (last._max.position ?? -1) + 1;
      await db.jobStep.create({
        data: {
          jobId,
          position,
          kind: 'undo',
          label: `Rétablir : commande « ${commandId} »`,
          status: 'PENDING',
        },
      });
      try {
        await this.setStep(jobId, position, 'RUNNING');
        const r = await ops.runCommand(agentId, commandId, jobId, `u${position}.out`);
        if (r.exitCode !== 0) {
          throw new OpError('command_failed', { exitCode: r.exitCode, stderrTail: r.stderrTail });
        }
        await this.setStep(jobId, position, 'OK', { durationMs: r.durationMs });
      } catch (e) {
        ok = false;
        await this.setStep(jobId, position, 'FAILED', { code: codeOf(e), ...detailOf(e) });
        await audit.record({
          actor: ctx.actor,
          type: 'job.undo_failed',
          result: 'failure',
          correlationId: ctx.correlationId,
          resource: `job:${jobId}`,
          metadata: { commandId },
        });
      }
    }
    try {
      await ops.clean(agentId, jobId);
    } catch {
      // Répertoire de travail non nettoyé (agent injoignable) : sans effet sur le résultat, repris à la reprise.
    }
    return ok;
  }

  /**
   * Rétention : au-delà de `keepLast`, les archives les plus anciennes NON protégées sont supprimées de toutes
   * leurs destinations. Suspendue pendant un plan de continuité actif (aucune perte de données en pleine crise).
   */
  async retain(recipeId: string, keepLast: number, ctx: RunContext): Promise<void> {
    const { db, ops, audit, clock } = this.d;
    if (await this.d.continuityActive()) {
      await audit.record({
        actor: ctx.actor,
        type: 'retention.suspended',
        result: 'success',
        correlationId: ctx.correlationId,
        resource: `recipe:${recipeId}`,
      });
      return;
    }
    const old = await db.archive.findMany({
      where: { recipeId, protected: false },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: keepLast,
      include: { copies: { include: { destination: true } }, recipe: true },
    });
    for (const a of old) {
      let allGone = true;
      for (const c of a.copies) {
        try {
          await ops.remove(a.recipe.agentId, c.destination.resourceId, a.name);
          await db.archiveCopy.update({ where: { id: c.id }, data: { status: 'DELETED' } });
        } catch {
          allGone = false;
        }
      }
      if (allGone) {
        await db.archive.delete({ where: { id: a.id } });
        await audit.record({
          actor: ctx.actor,
          type: 'archive.expired',
          result: 'success',
          correlationId: ctx.correlationId,
          resource: `archive:${a.id}`,
          metadata: { at: clock.now().toISOString() },
        });
      }
    }
  }
}
