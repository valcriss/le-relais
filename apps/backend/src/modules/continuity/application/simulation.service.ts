import { randomUUID } from 'node:crypto';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { conflict, notFound, validation } from '../../../shared/errors.js';
import type { Keyring } from '../../../shared/keyring.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import {
  type Cycle,
  STEP_TEMPLATE,
  activated,
  dueFrom,
  evaluate,
  resetCycle,
  validateSchedule,
} from '../domain/cycle.js';
import { normalizeEmail } from '../domain/recipients.js';
import { type DeliveryService, type NewOutbox, enqueue } from './delivery.service.js';
import { type Actor } from './continuity.service.js';
import { type Q, type RealRecipients, SIMULATION_LOCK } from './ports.js';

const DAY = 86_400_000;
const MAX_RUNNING = 5;
/** Adresse fictive des « personnes de confiance » simulées : jamais routée, remplacée par l'allowlist. */
const SIMULATED_REFERENT = 'referent-simule@simulation.invalid';

export interface SimulationInput {
  nDays: number;
  xDays: number;
}

export interface SimulationView {
  id: string;
  status: string;
  state: string;
  nDays: number;
  xDays: number;
  virtualNow: string;
  lastConfirmationAt: string;
  nextDueAt: string | null;
  allowlist: string[];
  createdAt: string;
  events: { virtualAt: string; type: string; detail: string }[];
  deliveries: {
    id: string;
    template: string;
    intended: string;
    used: string | null;
    status: string;
    error: string | null;
  }[];
}

type SimRow = NonNullable<Awaited<ReturnType<Db['simulation']['findUnique']>>>;
const cycleOf = (s: SimRow): Cycle => ({
  state: s.state,
  lastConfirmationAt: s.lastConfirmationAt,
  nextDueAt: s.nextDueAt,
});

/**
 * Simulations (docs/06) : contexte, horloge, jetons et file d'envois PROPRES ; aucune écriture sur le plan
 * réel ni sur son scheduler. Les envois passent par la route « simulation » de la remise (allowlist exclusive).
 */
export class SimulationService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly keyring: Keyring,
    private readonly delivery: DeliveryService,
    private readonly recipients: RealRecipients,
    private readonly audit: AuditService,
  ) {}

  private async locked<T>(fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.$transaction(async (q) => {
      await q.$executeRaw`SELECT pg_advisory_xact_lock(${SIMULATION_LOCK})`;
      return fn(q);
    });
  }

  private async view(id: string): Promise<SimulationView> {
    const s = await this.db.simulation.findUnique({
      where: { id },
      include: { events: { orderBy: { createdAt: 'asc' } } },
    });
    if (!s) throw notFound();
    const rows = await this.db.outbox.findMany({
      where: { simulationId: id },
      orderBy: { createdAt: 'asc' },
    });
    return {
      id: s.id,
      status: s.status,
      state: s.state,
      nDays: s.nDays,
      xDays: s.xDays,
      virtualNow: s.virtualNow.toISOString(),
      lastConfirmationAt: s.lastConfirmationAt.toISOString(),
      nextDueAt: s.nextDueAt?.toISOString() ?? null,
      allowlist: s.allowlist,
      createdAt: s.createdAt.toISOString(),
      events: s.events.map((e) => ({
        virtualAt: e.virtualAt.toISOString(),
        type: e.type,
        detail: e.detail,
      })),
      deliveries: rows.map((r) => ({
        id: r.id,
        template: r.templateKey,
        intended: r.recipient,
        used: r.usedRecipient,
        status: r.status,
        error: r.lastError,
      })),
    };
  }

  async list(): Promise<
    Pick<SimulationView, 'id' | 'status' | 'state' | 'virtualNow' | 'createdAt'>[]
  > {
    const rows = await this.db.simulation.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
    return rows.map((s) => ({
      id: s.id,
      status: s.status,
      state: s.state,
      virtualNow: s.virtualNow.toISOString(),
      createdAt: s.createdAt.toISOString(),
    }));
  }

  get(id: string): Promise<SimulationView> {
    return this.view(id);
  }

  /** SIM-004 : sans adresse de test valide et distincte des destinataires réels, aucune simulation. */
  async create(input: SimulationInput, actor: Actor): Promise<SimulationView> {
    const real = await this.db.continuitySettings.findUnique({ where: { id: 1 } });
    const schedule = {
      nDays: input.nDays,
      xDays: input.xDays,
      sendHour: real?.sendHour ?? 9,
      timeZone: real?.timeZone ?? 'Europe/Paris',
    };
    const error = validateSchedule(schedule);
    if (error) throw validation(error);
    const realSet = await this.recipients.all();
    const verified = await this.db.testAddress.findMany({ where: { verifiedAt: { not: null } } });
    const allowlist = verified.map((a) => normalizeEmail(a.email));
    if (allowlist.length === 0)
      throw conflict(
        'no_test_address',
        'Aucune adresse de test vérifiée : la simulation est bloquée.',
      );
    if (allowlist.some((a) => realSet.has(a)))
      throw conflict(
        'allowlist_overlaps_real',
        'Une adresse de test coïncide avec un destinataire réel.',
      );
    const id = await this.locked(async (q) => {
      if ((await q.simulation.count({ where: { status: 'RUNNING' } })) >= MAX_RUNNING)
        throw conflict('too_many_simulations', 'Trop de simulations en cours : terminez-en une.');
      const now = this.clock.now();
      const sim = await q.simulation.create({
        data: {
          ...schedule,
          virtualNow: now,
          cycleId: randomUUID(),
          lastConfirmationAt: now,
          nextDueAt: dueFrom(now, input.nDays, schedule),
          allowlist,
        },
      });
      await q.simulationEvent.create({
        data: {
          simulationId: sim.id,
          virtualAt: now,
          type: 'started',
          detail: `N=${input.nDays}, X=${input.xDays}`,
        },
      });
      return sim.id;
    });
    await this.record(actor, 'simulation.started', id);
    return this.view(id);
  }

  /** Avance l'horloge VIRTUELLE (jours, ou jusqu'à la prochaine échéance) et joue une étape du cycle simulé. */
  async advance(
    id: string,
    req: { days?: number; toNextDeadline?: boolean },
    actor: Actor,
  ): Promise<SimulationView> {
    await this.locked(async (q) => {
      const sim = await q.simulation.findUnique({ where: { id } });
      if (!sim) throw notFound();
      if (sim.status !== 'RUNNING')
        throw conflict('simulation_ended', 'Cette simulation est terminée.');
      let target: Date;
      if (req.toNextDeadline) {
        if (!sim.nextDueAt) throw conflict('no_deadline', 'Aucune échéance à atteindre.');
        target = sim.nextDueAt;
      } else {
        if (!req.days || !Number.isInteger(req.days) || req.days < 1 || req.days > 400)
          throw validation('Indiquez un nombre de jours entre 1 et 400.');
        target = new Date(sim.virtualNow.getTime() + req.days * DAY);
      }
      if (target.getTime() < sim.virtualNow.getTime()) target = sim.virtualNow;
      await q.simulationEvent.create({
        data: { simulationId: id, virtualAt: target, type: 'clock', detail: target.toISOString() },
      });
      const action = evaluate(cycleOf({ ...sim, virtualNow: target }), target);
      const rows: NewOutbox[] = [];
      const fan = (
        key: string,
        base: Omit<NewOutbox, 'idempotencyKey' | 'usedRecipient' | 'nextAttemptAt'>,
      ) =>
        sim.allowlist.forEach((used, i) =>
          rows.push({
            ...base,
            idempotencyKey: `sim:${id}:${key}:${i}`,
            usedRecipient: used,
            nextAttemptAt: this.clock.now(),
          }),
        );
      let update: Record<string, unknown> = { virtualNow: target };
      if (action.kind === 'send') {
        const owner = await q.owner.findFirstOrThrow({ where: { setupComplete: true } });
        fan(`${sim.cycleId}:step${action.step}`, {
          templateKey: STEP_TEMPLATE[action.step],
          recipient: owner.email,
          step: action.step,
          cycleId: sim.cycleId,
          simulationId: id,
        });
      } else if (action.kind === 'activate') {
        const next = activated(cycleOf(sim));
        update = {
          virtualNow: target,
          state: next.state,
          nextDueAt: null,
          status: 'COMPLETED',
          endedAt: this.clock.now(),
        };
        await q.simulationEvent.create({
          data: {
            simulationId: id,
            virtualAt: target,
            type: 'activated',
            detail: 'Aucun droit réel ouvert',
          },
        });
        fan(`${sim.cycleId}:activation`, {
          templateKey: 'activation_notice',
          recipient: SIMULATED_REFERENT,
          contactFirstName: 'Référent',
          cycleId: sim.cycleId,
          simulationId: id,
        });
      }
      await q.simulation.update({ where: { id }, data: update });
      await enqueue(q, rows);
    });
    await this.delivery.deliverDue();
    await this.record(actor, 'simulation.advanced', id);
    return this.view(id);
  }

  private async resetIn(q: Q, sim: SimRow): Promise<void> {
    const c = resetCycle(sim.virtualNow, sim);
    await q.confirmationToken.updateMany({
      where: { simulationId: sim.id, usedAt: null, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
    await q.outbox.updateMany({
      where: { simulationId: sim.id, status: { in: ['PENDING', 'FAILED', 'SENDING'] } },
      data: { status: 'CANCELLED', lockedAt: null },
    });
    await q.simulation.update({ where: { id: sim.id }, data: { ...c, cycleId: randomUUID() } });
    await q.simulationEvent.create({
      data: { simulationId: sim.id, virtualAt: sim.virtualNow, type: 'confirmed', detail: '' },
    });
  }

  async confirmManually(id: string, actor: Actor): Promise<SimulationView> {
    await this.locked(async (q) => {
      const sim = await q.simulation.findUnique({ where: { id } });
      if (!sim) throw notFound();
      if (sim.status !== 'RUNNING' || sim.state === 'CONTINUITY_ACTIVE')
        throw conflict('simulation_ended', 'Cette simulation est terminée.');
      await this.resetIn(q, sim);
    });
    await this.record(actor, 'simulation.confirmed', id);
    return this.view(id);
  }

  /** Confirmation par le lien reçu en simulation : accepte UNIQUEMENT un jeton de simulation (SIM-010). */
  async confirmWithToken(token: string): Promise<void> {
    const hash = this.keyring.hash('confirmation-token', token);
    await this.locked(async (q) => {
      const t = await q.confirmationToken.findUnique({ where: { tokenHash: hash } });
      if (!t || !t.simulationId || t.usedAt || t.revokedAt) throw notFound();
      const sim = await q.simulation.findUnique({ where: { id: t.simulationId } });
      if (!sim || sim.cycleId !== t.cycleId || sim.status !== 'RUNNING') throw notFound();
      await this.resetIn(q, sim);
      await q.confirmationToken.update({ where: { id: t.id }, data: { usedAt: this.clock.now() } });
    });
  }

  async cancel(id: string, actor: Actor): Promise<SimulationView> {
    await this.locked(async (q) => {
      const sim = await q.simulation.findUnique({ where: { id } });
      if (!sim) throw notFound();
      if (sim.status !== 'RUNNING')
        throw conflict('simulation_ended', 'Cette simulation est terminée.');
      await q.outbox.updateMany({
        where: { simulationId: id, status: { in: ['PENDING', 'FAILED', 'SENDING'] } },
        data: { status: 'CANCELLED', lockedAt: null },
      });
      await q.simulation.update({
        where: { id },
        data: { status: 'CANCELLED', endedAt: this.clock.now() },
      });
      await q.simulationEvent.create({
        data: { simulationId: id, virtualAt: sim.virtualNow, type: 'cancelled', detail: '' },
      });
    });
    await this.record(actor, 'simulation.cancelled', id);
    return this.view(id);
  }

  private record(actor: Actor, type: string, resource: string) {
    return this.audit.record({
      actor: actor.ownerId,
      type,
      result: 'success',
      correlationId: actor.correlationId,
      resource,
    });
  }
}
