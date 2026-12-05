import { randomUUID } from 'node:crypto';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { conflict, notFound, validation } from '../../../shared/errors.js';
import type { Keyring } from '../../../shared/keyring.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import {
  type Cycle,
  type Schedule,
  activated,
  dueFrom,
  evaluate,
  resetCycle,
  shiftDue,
  validateSchedule,
  STEP_TEMPLATE,
} from '../domain/cycle.js';
import type { ContinuityState } from '../domain/cycle.js';
import { type NewOutbox, enqueue } from './delivery.service.js';
import {
  type ActivationHook,
  CONTINUITY_LOCK,
  type Logger,
  type Q,
  type ReferentDirectory,
  noActivationHook,
} from './ports.js';
import type { Courier } from '../infrastructure/courier.js';

const DAY = 86_400_000;
/** Rappel d'un contrôle spam/non reçu manuel (docs/05 : 90 jours proposés). */
export const SPAM_CHECK_DAYS = 90;

export interface Actor {
  ownerId: string;
  correlationId: string;
}

export interface ContinuityStatus {
  armed: boolean;
  state: ContinuityState;
  nDays: number;
  xDays: number;
  sendHour: number;
  timeZone: string;
  lastConfirmationAt: string;
  nextDueAt: string | null;
  maintenanceStartedAt: string | null;
  schedulerBlocked: boolean;
  mailEnabled: boolean;
  activation: { id: string; activatedAt: string } | null;
  pendingDeliveries: number;
  incidents: number;
  testEveryDays: number;
  spamCheckDue: boolean;
  version: number;
}

export interface SettingsInput {
  nDays: number;
  xDays: number;
  sendHour: number;
  timeZone: string;
  testEveryDays: number;
}

export type TickResult =
  | { action: 'idle' }
  | { action: 'none' }
  | { action: 'send'; step: number; enqueued: boolean }
  | { action: 'activate'; notified: number };

const cycleOf = (s: {
  state: ContinuityState;
  lastConfirmationAt: Date;
  nextDueAt: Date | null;
}): Cycle => ({
  state: s.state,
  lastConfirmationAt: s.lastConfirmationAt,
  nextDueAt: s.nextDueAt,
});

/**
 * Plan unique de continuité réel (docs/03). Toute transition se fait dans une transaction sous verrou
 * consultatif : confirmation, tick du scheduler, activation et reprise ne peuvent pas se croiser.
 */
export class ContinuityService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly keyring: Keyring,
    private readonly courier: Courier,
    private readonly referents: ReferentDirectory,
    private readonly audit: AuditService,
    private readonly log: Logger,
    private readonly hook: ActivationHook = noActivationHook,
  ) {}

  private async locked<T>(fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.$transaction(async (q) => {
      await q.$executeRaw`SELECT pg_advisory_xact_lock(${CONTINUITY_LOCK})`;
      return fn(q);
    });
  }

  private async settings(q: Q | Db) {
    const existing = await q.continuitySettings.findUnique({ where: { id: 1 } });
    if (existing) return existing;
    const now = this.clock.now();
    return q.continuitySettings.create({
      data: {
        id: 1,
        cycleId: randomUUID(),
        lastConfirmationAt: now,
        nextDueAt: dueFrom(now, 30, { nDays: 30, xDays: 7, sendHour: 9, timeZone: 'Europe/Paris' }),
      },
    });
  }

  async status(): Promise<ContinuityStatus> {
    const s = await this.settings(this.db);
    const now = this.clock.now();
    const [activation, pending, incidents] = await Promise.all([
      this.db.activation.findFirst({ where: { endedAt: null } }),
      this.db.outbox.count({
        where: { simulationId: null, status: { in: ['PENDING', 'SENDING', 'FAILED'] } },
      }),
      this.db.outbox.count({ where: { simulationId: null, status: 'DEAD' } }),
    ]);
    return {
      armed: s.armed,
      state: s.state,
      nDays: s.nDays,
      xDays: s.xDays,
      sendHour: s.sendHour,
      timeZone: s.timeZone,
      lastConfirmationAt: s.lastConfirmationAt.toISOString(),
      nextDueAt: s.nextDueAt?.toISOString() ?? null,
      maintenanceStartedAt: s.maintenanceStartedAt?.toISOString() ?? null,
      schedulerBlocked: s.schedulerBlocked,
      mailEnabled: this.courier.enabled,
      activation: activation
        ? { id: activation.id, activatedAt: activation.activatedAt.toISOString() }
        : null,
      pendingDeliveries: pending,
      incidents,
      testEveryDays: s.testEveryDays,
      spamCheckDue:
        !s.lastSpamCheckAt || now.getTime() - s.lastSpamCheckAt.getTime() > SPAM_CHECK_DAYS * DAY,
      version: s.version,
    };
  }

  async updateSettings(input: SettingsInput, actor: Actor): Promise<ContinuityStatus> {
    const error = validateSchedule(input);
    if (error) throw validation(error);
    if (
      !Number.isInteger(input.testEveryDays) ||
      input.testEveryDays < 1 ||
      input.testEveryDays > 365
    )
      throw validation('La fréquence des tests doit être comprise entre 1 et 365 jours.');
    await this.locked(async (q) => {
      const s = await this.settings(q);
      // Seule la veille recalcule l'échéance : une étape déjà en cours garde son échéance.
      const nextDueAt =
        s.state === 'STANDBY' ? dueFrom(s.lastConfirmationAt, input.nDays, input) : s.nextDueAt;
      await q.continuitySettings.update({
        where: { id: 1 },
        data: { ...input, nextDueAt, version: { increment: 1 } },
      });
    });
    await this.record(actor, 'continuity.settings_updated', { ...input });
    return this.status();
  }

  async arm(actor: Actor): Promise<ContinuityStatus> {
    if (!this.courier.enabled)
      throw conflict('mail_disabled', 'Aucun transport e-mail n’est configuré.');
    await this.locked(async (q) => {
      const s = await this.settings(q);
      if (s.state === 'CONTINUITY_ACTIVE')
        throw conflict('continuity_active', 'Le plan est activé : reprenez le contrôle d’abord.');
      const c = resetCycle(this.clock.now(), s as Schedule);
      await q.continuitySettings.update({
        where: { id: 1 },
        data: { armed: true, ...c, cycleId: randomUUID(), version: { increment: 1 } },
      });
    });
    await this.record(actor, 'continuity.armed');
    return this.status();
  }

  async disarm(actor: Actor): Promise<ContinuityStatus> {
    await this.locked(async (q) => {
      await this.settings(q);
      await q.continuitySettings.update({
        where: { id: 1 },
        data: { armed: false, version: { increment: 1 } },
      });
    });
    await this.record(actor, 'continuity.disarmed');
    return this.status();
  }

  /** Nouveau cycle : anciens jetons et envois non terminés invalidés (confirmation avant activation). */
  private async startCycle(q: Q, oldCycleId: string, now: Date, s: Schedule): Promise<void> {
    await q.confirmationToken.updateMany({
      where: { cycleId: oldCycleId, usedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    await q.outbox.updateMany({
      where: {
        cycleId: oldCycleId,
        simulationId: null,
        status: { in: ['PENDING', 'FAILED', 'SENDING'] },
      },
      data: { status: 'CANCELLED', lockedAt: null },
    });
    await q.continuitySettings.update({
      where: { id: 1 },
      data: { ...resetCycle(now, s), cycleId: randomUUID(), version: { increment: 1 } },
    });
  }

  private async confirmIn(q: Q, now: Date): Promise<void> {
    const s = await this.settings(q);
    if (s.state === 'CONTINUITY_ACTIVE')
      throw conflict(
        'continuity_active',
        'Le plan est activé : une confirmation ne suffit pas, reprenez le contrôle depuis l’administration.',
      );
    await this.startCycle(q, s.cycleId, now, s as Schedule);
  }

  /** Confirmation manuelle depuis l'administration. */
  async confirmManually(actor: Actor): Promise<ContinuityStatus> {
    await this.locked((q) => this.confirmIn(q, this.clock.now()));
    await this.record(actor, 'continuity.confirmed', { by: 'admin' });
    return this.status();
  }

  /** Confirmation par jeton à usage unique (POST uniquement ; le GET de la page ne change rien). */
  async confirmWithToken(token: string, correlationId: string): Promise<void> {
    const hash = this.keyring.hash('confirmation-token', token);
    await this.locked(async (q) => {
      const t = await q.confirmationToken.findUnique({ where: { tokenHash: hash } });
      const s = await this.settings(q);
      // Jetons de simulation, utilisés, révoqués ou d'un ancien cycle : même refus, aucun détail.
      if (!t || t.simulationId !== null || t.usedAt || t.revokedAt || t.cycleId !== s.cycleId)
        throw notFound();
      const now = this.clock.now();
      await this.confirmIn(q, now);
      await q.confirmationToken.update({ where: { id: t.id }, data: { usedAt: now } });
    });
    await this.audit.record({
      actor: 'token',
      type: 'continuity.confirmed',
      result: 'success',
      correlationId,
      metadata: { by: 'token' },
    });
  }

  /** Reprise de contrôle (réauthentification exigée par la route) : désactive le plan et ouvre un nouveau cycle. */
  async takeover(actor: Actor): Promise<ContinuityStatus> {
    const people = await this.referents.addresses();
    await this.locked(async (q) => {
      const s = await this.settings(q);
      if (s.state !== 'CONTINUITY_ACTIVE')
        throw conflict('not_active', 'Le plan n’est pas activé.');
      const now = this.clock.now();
      await q.activation.updateMany({ where: { endedAt: null }, data: { endedAt: now } });
      await this.startCycle(q, s.cycleId, now, s as Schedule);
      const cycleId = (await q.continuitySettings.findUniqueOrThrow({ where: { id: 1 } })).cycleId;
      await enqueue(
        q,
        people.map((p) => ({
          idempotencyKey: `real:${cycleId}:takeover:${p.email.toLowerCase()}`,
          templateKey: 'takeover_notice',
          recipient: p.email,
          contactFirstName: p.firstName,
          cycleId,
          nextAttemptAt: now,
        })),
      );
    });
    await this.referents.revokeAll();
    await this.record(actor, 'continuity.takeover', { notified: people.length });
    return this.status();
  }

  async startMaintenance(actor: Actor): Promise<ContinuityStatus> {
    await this.locked(async (q) => {
      const s = await this.settings(q);
      if (s.maintenanceStartedAt)
        throw conflict('already_in_maintenance', 'La maintenance est déjà en cours.');
      await q.continuitySettings.update({
        where: { id: 1 },
        data: { maintenanceStartedAt: this.clock.now(), version: { increment: 1 } },
      });
    });
    await this.record(actor, 'continuity.maintenance_started');
    return this.status();
  }

  /** Fin de maintenance : les échéances sont décalées de sa durée (docs/03). */
  async endMaintenance(actor: Actor): Promise<ContinuityStatus> {
    await this.locked(async (q) => {
      const s = await this.settings(q);
      if (!s.maintenanceStartedAt)
        throw conflict('not_in_maintenance', 'Aucune maintenance en cours.');
      await q.continuitySettings.update({
        where: { id: 1 },
        data: {
          maintenanceStartedAt: null,
          nextDueAt: shiftDue(s.nextDueAt, s.maintenanceStartedAt, this.clock.now()),
          version: { increment: 1 },
        },
      });
    });
    await this.record(actor, 'continuity.maintenance_ended');
    return this.status();
  }

  /** Bloque le scheduler (restauration en cours) ; seule une action habilitée le relance. */
  async setSchedulerBlocked(blocked: boolean, actor: Actor): Promise<ContinuityStatus> {
    await this.locked(async (q) => {
      await this.settings(q);
      await q.continuitySettings.update({
        where: { id: 1 },
        data: { schedulerBlocked: blocked, version: { increment: 1 } },
      });
    });
    await this.record(
      actor,
      blocked ? 'continuity.scheduler_blocked' : 'continuity.scheduler_unblocked',
    );
    return this.status();
  }

  /**
   * Passage périodique du scheduler. Idempotent : les envois sont dédoublonnés par clé et l'état n'avance
   * qu'à l'acceptation SMTP. N'agit jamais en simulation, en maintenance, bloqué ou désarmé.
   */
  async tick(): Promise<TickResult> {
    const result = await this.locked<TickResult>(async (q) => {
      const s = await this.settings(q);
      if (!s.armed || s.schedulerBlocked || s.maintenanceStartedAt) return { action: 'idle' };
      const now = this.clock.now();
      await this.scheduleDeliveryTests(q, s, now);
      const action = evaluate(cycleOf(s), now);
      if (action.kind === 'none') return { action: 'none' };
      if (action.kind === 'send') {
        const owner = await q.owner.findFirst({ where: { setupComplete: true } });
        if (!owner) return { action: 'none' };
        const rows: NewOutbox[] = [
          {
            idempotencyKey: `real:${s.cycleId}:step${action.step}`,
            templateKey: STEP_TEMPLATE[action.step],
            recipient: owner.email,
            step: action.step,
            cycleId: s.cycleId,
            nextAttemptAt: now,
          },
        ];
        return { action: 'send', step: action.step, enqueued: (await enqueue(q, rows)) > 0 };
      }
      // Activation et ouverture des droits : atomiques (une seule transaction).
      const people = await this.referents.addresses();
      const activation = await q.activation.create({
        data: { cycleId: s.cycleId, activatedAt: now },
      });
      await this.hook.onActivated(q, activation.id, now);
      await q.confirmationToken.updateMany({
        where: { cycleId: s.cycleId, usedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      await q.outbox.updateMany({
        where: {
          cycleId: s.cycleId,
          simulationId: null,
          status: { in: ['PENDING', 'FAILED', 'SENDING'] },
        },
        data: { status: 'CANCELLED', lockedAt: null },
      });
      const next = activated(cycleOf(s));
      await q.continuitySettings.update({
        where: { id: 1 },
        data: { state: next.state, nextDueAt: null, version: { increment: 1 } },
      });
      await enqueue(
        q,
        people.map((p) => ({
          idempotencyKey: `real:${s.cycleId}:activation:${p.email.toLowerCase()}`,
          templateKey: 'activation_notice',
          recipient: p.email,
          contactFirstName: p.firstName,
          cycleId: s.cycleId,
          nextAttemptAt: now,
        })),
      );
      return { action: 'activate', notified: people.length };
    });
    if (result.action === 'activate') {
      await this.audit.record({
        actor: 'system',
        type: 'continuity.activated',
        result: 'success',
        correlationId: randomUUID(),
        metadata: { notified: result.notified },
      });
      this.log.warn({ notified: result.notified }, 'plan de continuité activé');
    }
    return result;
  }

  /** Tests de délivrabilité périodiques vers les adresses de test vérifiées (jamais vers un destinataire réel). */
  private async scheduleDeliveryTests(
    q: Q,
    s: { testEveryDays: number; lastDeliveryTestAt: Date | null },
    now: Date,
  ): Promise<void> {
    if (
      s.lastDeliveryTestAt &&
      now.getTime() - s.lastDeliveryTestAt.getTime() < s.testEveryDays * DAY
    )
      return;
    const addresses = await q.testAddress.findMany({ where: { verifiedAt: { not: null } } });
    if (addresses.length === 0) return;
    await enqueue(
      q,
      addresses.map((a) => ({
        idempotencyKey: `test:${now.toISOString().slice(0, 10)}:${a.id}`,
        templateKey: 'delivery_test',
        isTest: true,
        recipient: a.email,
        nextAttemptAt: now,
      })),
    );
    await q.continuitySettings.update({ where: { id: 1 }, data: { lastDeliveryTestAt: now } });
  }

  private record(
    actor: Actor,
    type: string,
    metadata: Record<string, string | number | boolean | null> = {},
  ) {
    return this.audit.record({
      actor: actor.ownerId,
      type,
      result: 'success',
      correlationId: actor.correlationId,
      metadata,
    });
  }
}
