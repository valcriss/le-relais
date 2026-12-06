import { randomBytes } from 'node:crypto';
import type { Db } from '../../../db.js';
import { Prisma } from '../../../generated/prisma/client.js';
import type { Clock } from '../../../shared/clock.js';
import type { Keyring } from '../../../shared/keyring.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import { type Schedule, type SendStep, afterSent } from '../domain/cycle.js';
import { retryDelayMinutes } from '../domain/delivery.js';
import {
  IsolationError,
  assertSimulationRecipients,
  maskEmail,
  normalizeEmail,
} from '../domain/recipients.js';
import { type NotificationKey, renderTemplate } from '../domain/templates.js';
import type { Courier } from '../infrastructure/courier.js';
import {
  CONTINUITY_LOCK,
  type Logger,
  type Q,
  type RealRecipients,
  type ReferentDirectory,
  SIMULATION_LOCK,
} from './ports.js';
import type { TemplateService } from './templates.service.js';

type Writer = Db | Q;
const BATCH = 20;
/** Un envoi « en cours » plus ancien que ceci est considéré comme interrompu (arrêt du worker). */
const STALE_MS = 10 * 60_000;
const DAY = 86_400_000;

export interface NewOutbox {
  idempotencyKey: string;
  templateKey: NotificationKey;
  recipient: string;
  contactFirstName?: string;
  step?: SendStep;
  cycleId?: string;
  simulationId?: string;
  isTest?: boolean;
  usedRecipient?: string;
  nextAttemptAt: Date;
}

/** Ajoute des envois à la file ; une clé d'idempotence déjà présente est ignorée (jamais de doublon). */
export async function enqueue(q: Writer, rows: NewOutbox[]): Promise<number> {
  if (rows.length === 0) return 0;
  const res = await q.outbox.createMany({
    data: rows.map((r) => ({
      idempotencyKey: r.idempotencyKey,
      templateKey: r.templateKey,
      recipient: normalizeEmail(r.recipient),
      contactFirstName: r.contactFirstName ?? null,
      step: r.step ?? null,
      cycleId: r.cycleId ?? null,
      simulationId: r.simulationId ?? null,
      isTest: r.isTest ?? false,
      usedRecipient: r.usedRecipient ? normalizeEmail(r.usedRecipient) : null,
      nextAttemptAt: r.nextAttemptAt,
    })),
    skipDuplicates: true,
  });
  return res.count;
}

type Route = 'real' | 'simulation' | 'test';
type OutboxRow = Prisma.OutboxGetPayload<object>;

export interface DeliveryReport {
  accepted: number;
  retried: number;
  dead: number;
}

/**
 * Remise des e-mails (docs/05, docs/06). Trois routes DISTINCTES, choisies uniquement d'après la ligne de la
 * file, jamais d'après une configuration : réel, test de délivrabilité, simulation. Chacune applique son
 * contrôle final avant SMTP, à chaque envoi ; aucune ne retombe sur une autre (pas de repli).
 */
export class DeliveryService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly keyring: Keyring,
    private readonly courier: Courier,
    private readonly templates: TemplateService,
    private readonly recipients: RealRecipients,
    private readonly referents: ReferentDirectory,
    private readonly audit: AuditService,
    private readonly publicUrl: string,
    private readonly log: Logger,
    /** Maintenance ou mode sécurisé : aucune remise (les envois restent dans la file). */
    private readonly paused: () => Promise<boolean> = async () => false,
  ) {}

  /** Envoie les messages dus. Sûr en concurrence (verrous de ligne) ; reprend les envois interrompus. */
  async deliverDue(): Promise<DeliveryReport> {
    const now = this.clock.now();
    const report: DeliveryReport = { accepted: 0, retried: 0, dead: 0 };
    if (await this.paused()) return report;
    const claimed = await this.db.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE "Outbox" SET status = 'SENDING', "lockedAt" = ${now}, attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM "Outbox"
        WHERE (status IN ('PENDING', 'FAILED') AND "nextAttemptAt" <= ${now})
           OR (status = 'SENDING' AND "lockedAt" < ${new Date(now.getTime() - STALE_MS)})
        ORDER BY "nextAttemptAt" LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
      RETURNING id`);
    for (const { id } of claimed) {
      const outcome = await this.process(id);
      report[outcome] += 1;
    }
    return report;
  }

  private routeOf(row: OutboxRow): Route {
    if (row.simulationId) return 'simulation';
    return row.isTest ? 'test' : 'real';
  }

  private async fail(row: OutboxRow, error: string, final: boolean): Promise<'retried' | 'dead'> {
    const delay = final ? null : retryDelayMinutes(row.attempts);
    const now = this.clock.now();
    if (delay !== null) {
      await this.db.outbox.update({
        where: { id: row.id },
        data: {
          status: 'FAILED',
          lastError: error,
          lockedAt: null,
          nextAttemptAt: new Date(now.getTime() + delay * 60_000),
        },
      });
      return 'retried';
    }
    await this.db.outbox.update({
      where: { id: row.id },
      data: { status: 'DEAD', lastError: error, lockedAt: null },
    });
    await this.audit.record({
      actor: 'system',
      type: 'notification.delivery_dead',
      result: 'failure',
      correlationId: row.id,
      resource: row.templateKey,
      metadata: { route: this.routeOf(row), error, attempts: row.attempts },
    });
    return 'dead';
  }

  private async process(id: string): Promise<keyof DeliveryReport> {
    const row = await this.db.outbox.findUniqueOrThrow({ where: { id } });
    const route = this.routeOf(row);
    let tokenId: string | null = null;
    try {
      const simulation = row.simulationId
        ? await this.db.simulation.findUnique({ where: { id: row.simulationId } })
        : null;
      if (route === 'simulation' && (!simulation || simulation.status === 'CANCELLED')) {
        await this.db.outbox.update({
          where: { id },
          data: { status: 'CANCELLED', lockedAt: null },
        });
        return 'dead';
      }
      const real = await this.recipients.all();
      const to = await this.finalRecipient(row, route, simulation?.allowlist ?? [], real);

      const owner = await this.db.owner.findFirstOrThrow({ where: { setupComplete: true } });
      const settings = simulation
        ? null
        : await this.db.continuitySettings.findUnique({ where: { id: 1 } });
      const now = simulation?.virtualNow ?? this.clock.now();
      const last = simulation?.lastConfirmationAt ?? settings?.lastConfirmationAt ?? now;
      const zone = simulation?.timeZone ?? settings?.timeZone ?? 'Europe/Paris';
      const base = simulation ? `${this.publicUrl}/simulation` : this.publicUrl;

      let confirmationUrl = `${this.publicUrl}/confirmation#exemple-fictif`;
      if (row.step !== null) {
        const token = randomBytes(32).toString('base64url');
        const created = await this.db.confirmationToken.create({
          data: {
            tokenHash: this.keyring.hash('confirmation-token', token),
            cycleId: row.cycleId as string,
            outboxId: row.id,
            simulationId: row.simulationId,
          },
        });
        tokenId = created.id;
        confirmationUrl = `${base}/confirmation#t=${token}`;
      }
      // Lien d'accès personnel : uniquement sur la route RÉELLE ; une simulation n'en reçoit jamais de vrai.
      const accessToken =
        route === 'real' && row.templateKey === 'activation_notice'
          ? await this.referents.accessToken(row.recipient)
          : null;
      const accessUrl = simulation
        ? `${base}/acces#exemple-fictif`
        : accessToken
          ? `${base}/acces#t=${accessToken}`
          : '';
      const values: Record<string, string> = {
        'access.url': accessUrl,
        'owner.firstName': owner.firstName,
        'contact.firstName': row.contactFirstName ?? '',
        'portal.url': base,
        'lastConfirmation.date': new Intl.DateTimeFormat('fr-FR', {
          dateStyle: 'long',
          timeZone: zone,
        }).format(last),
        'absence.days': String(Math.max(0, Math.floor((now.getTime() - last.getTime()) / DAY))),
        'confirmation.url': confirmationUrl,
      };
      const body = renderTemplate(await this.templates.get(row.templateKey), values);
      const message =
        route === 'simulation'
          ? {
              to,
              subject: `[SIMULATION] ${body.subject}`,
              text: `[SIMULATION] Message fictif, aucun effet réel.\n\n${body.text}`,
              html: `<p><strong>[SIMULATION]</strong> Message fictif, aucun effet réel.</p>${body.html}`,
            }
          : { to, ...body };

      this.log.info(
        {
          route,
          template: row.templateKey,
          intended: maskEmail(row.recipient),
          used: maskEmail(to),
        },
        'envoi',
      );
      await this.courier.deliver(message);
      await this.accept(row, simulation ? 'simulation' : 'real');
      return 'accepted';
    } catch (e) {
      if (tokenId) {
        await this.db.confirmationToken.update({
          where: { id: tokenId },
          data: { revokedAt: this.clock.now() },
        });
      }
      if (e instanceof IsolationError) {
        this.log.warn({ route, code: e.code }, 'envoi bloqué par le contrôle d’isolation');
        return this.fail(row, `isolation:${e.code}`, true);
      }
      return this.fail(row, e instanceof Error ? e.message.slice(0, 200) : 'erreur', false);
    }
  }

  /** Contrôle final avant SMTP (SIM-002 à SIM-004) : le destinataire effectif est décidé ICI, par route. */
  private async finalRecipient(
    row: OutboxRow,
    route: Route,
    allowlist: string[],
    real: Set<string>,
  ): Promise<string> {
    if (route === 'real') {
      if (!real.has(normalizeEmail(row.recipient))) throw new IsolationError('not_allowlisted');
      return row.recipient;
    }
    if (route === 'test') {
      const verified = await this.db.testAddress.findFirst({
        where: { email: row.recipient, verifiedAt: { not: null } },
      });
      if (!verified) throw new IsolationError('no_allowlist');
      if (real.has(normalizeEmail(row.recipient))) throw new IsolationError('real_recipient');
      return row.recipient;
    }
    const used = row.usedRecipient ?? '';
    assertSimulationRecipients(used ? [used] : [], allowlist, real);
    return used;
  }

  /** Succès SMTP : ligne acceptée et, pour un e-mail d'étape, avancement du cycle sous verrou, le tout atomique. */
  private async accept(row: OutboxRow, scope: 'real' | 'simulation'): Promise<void> {
    await this.db.$transaction(async (q) => {
      const at = this.clock.now();
      await q.outbox.update({
        where: { id: row.id },
        data: { status: 'ACCEPTED', acceptedAt: at, lockedAt: null, lastError: null },
      });
      if (row.step === null) return;
      const step = row.step as SendStep;
      if (scope === 'real') {
        await q.$executeRaw`SELECT pg_advisory_xact_lock(${CONTINUITY_LOCK})`;
        const s = await q.continuitySettings.findUniqueOrThrow({ where: { id: 1 } });
        if (s.cycleId !== row.cycleId) return;
        const next = afterSent(s, step, at, s as Schedule);
        if (next) {
          await q.continuitySettings.update({
            where: { id: 1 },
            data: { state: next.state, nextDueAt: next.nextDueAt, version: { increment: 1 } },
          });
        }
      } else {
        await q.$executeRaw`SELECT pg_advisory_xact_lock(${SIMULATION_LOCK})`;
        const sim = await q.simulation.findUniqueOrThrow({
          where: { id: row.simulationId as string },
        });
        if (sim.cycleId !== row.cycleId) return;
        const next = afterSent(sim, step, sim.virtualNow, sim);
        if (next) {
          await q.simulation.update({
            where: { id: sim.id },
            data: { state: next.state, nextDueAt: next.nextDueAt },
          });
          await q.simulationEvent.create({
            data: {
              simulationId: sim.id,
              virtualAt: sim.virtualNow,
              type: `email_${step}`,
              detail: row.templateKey,
            },
          });
        }
      }
    });
  }
}
