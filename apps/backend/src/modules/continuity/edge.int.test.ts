import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMAIL,
  type Client,
  type FakeClock,
  type SeededOwner,
  RecordingCourier,
  db,
  loginFull,
  makeApp,
  makeContinuity,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';
import { noReferents } from './application/ports.js';

let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;
let courier: RecordingCourier;
let svc: ReturnType<typeof makeContinuity>;
const actor = () => ({ ownerId: owner.id, correlationId: 'corr-edge-0001' });

beforeEach(async () => {
  await resetDb();
  courier = new RecordingCourier();
  ({ app, clock } = await makeApp(undefined, {}, undefined, { courier }));
  svc = makeContinuity(clock, courier);
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
});
afterAll(() => db.$disconnect());

describe('cas limites du plan de continuité', () => {
  it('GET /continuity : état lisible par le propriétaire authentifié', async () => {
    const res = await admin.call('GET', '/api/v1/continuity');
    expect(res.statusCode).toBe(200);
    expect(res.json().state).toBe('STANDBY');
  });

  it('refuse une fréquence de tests hors bornes au niveau du service', async () => {
    const s = await svc.continuity.status();
    const base = {
      nDays: s.nDays,
      xDays: s.xDays,
      sendHour: s.sendHour,
      timeZone: s.timeZone,
      testEveryDays: 0,
    };
    await expect(svc.continuity.updateSettings(base, actor())).rejects.toThrow(/fréquence/);
    await expect(
      svc.continuity.updateSettings({ ...base, testEveryDays: 400 }, actor()),
    ).rejects.toThrow(/fréquence/);
    await expect(
      svc.continuity.updateSettings({ ...base, testEveryDays: 1.5 }, actor()),
    ).rejects.toThrow(/fréquence/);
  });

  it('blocage puis déblocage du scheduler audités', async () => {
    expect((await svc.continuity.setSchedulerBlocked(true, actor())).schedulerBlocked).toBe(true);
    expect((await svc.continuity.setSchedulerBlocked(false, actor())).schedulerBlocked).toBe(false);
    const types = (await db.auditEvent.findMany()).map((e) => e.type);
    expect(types).toContain('continuity.scheduler_blocked');
    expect(types).toContain('continuity.scheduler_unblocked');
  });

  it('l’annuaire des référents vide ne révoque rien', async () => {
    expect(await noReferents.addresses()).toEqual([]);
    await expect(noReferents.revokeAll()).resolves.toBeUndefined();
  });

  it('une erreur non standard du transport est tracée sans fuite et réessayée', async () => {
    courier.deliver = () => Promise.reject('panne brute');
    await db.outbox.deleteMany();
    await db.outbox.create({
      data: {
        idempotencyKey: 'k-non-error',
        templateKey: 'delivery_test',
        recipient: EMAIL,
        isTest: false,
        status: 'PENDING',
        nextAttemptAt: new Date(0),
      },
    });
    const report = await svc.delivery.deliverDue();
    expect(report.retried + report.dead).toBe(1);
    const row = await db.outbox.findFirstOrThrow();
    expect(row.lastError).toBe('erreur');
  });

  it('cycle réel remplacé pendant l’envoi : e-mail accepté, état du nouveau cycle intact', async () => {
    await svc.continuity.arm(actor());
    const due = (await svc.continuity.status()).nextDueAt!;
    clock.set(new Date(due));
    await svc.continuity.tick();
    courier.deliver = async () => {
      await db.continuitySettings.update({ where: { id: 1 }, data: { cycleId: 'autre-cycle' } });
    };
    const before = await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } });
    await svc.delivery.deliverDue();
    const after = await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } });
    expect(after.state).toBe(before.state);
    expect((await db.outbox.findFirstOrThrow()).status).toBe('ACCEPTED');
  });

  it('étape déjà dépassée : e-mail accepté sans régression d’état, historique sans date d’acceptation', async () => {
    await svc.continuity.arm(actor());
    const s = await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } });
    await db.outbox.create({
      data: {
        idempotencyKey: 'k-step-2',
        templateKey: 'reminder_1',
        recipient: EMAIL,
        step: 2,
        cycleId: s.cycleId,
        status: 'PENDING',
        nextAttemptAt: new Date(0),
      },
    });
    await db.outbox.create({
      data: {
        idempotencyKey: 'k-pending',
        templateKey: 'delivery_test',
        recipient: EMAIL,
        status: 'PENDING',
        nextAttemptAt: new Date('2100-01-01'),
      },
    });
    await svc.delivery.deliverDue();
    expect((await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } })).state).toBe(
      s.state,
    );
    const hist = await svc.notifications.history('real', 10);
    expect(hist.some((h) => h.acceptedAt === null)).toBe(true);
  });

  it('simulation dont le cycle change pendant l’envoi : état de simulation intact', async () => {
    await db.testAddress.create({
      data: { email: 'boite-test@exemple.test', verifiedAt: new Date() },
    });
    const sim = await svc.simulations.create({ nDays: 5, xDays: 2 }, actor());
    courier.deliver = async () => {
      await db.simulation.update({ where: { id: sim.id }, data: { cycleId: 'autre-cycle' } });
    };
    await svc.simulations.advance(sim.id, { toNextDeadline: true }, actor());
    const after = await db.simulation.findUniqueOrThrow({ where: { id: sim.id } });
    expect(after.state).toBe('STANDBY');
  });
});
