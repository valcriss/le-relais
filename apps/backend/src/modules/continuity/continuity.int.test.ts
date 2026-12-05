import type { ContinuityStatus } from '@relais/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMAIL,
  FakeReferents,
  RecordingCourier,
  type Client,
  type FakeClock,
  type SeededOwner,
  db,
  loginFull,
  makeApp,
  makeContinuity,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';

let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;
let courier: RecordingCourier;
let referents: FakeReferents;
let svc: ReturnType<typeof makeContinuity>;

beforeEach(async () => {
  await resetDb();
  courier = new RecordingCourier();
  referents = new FakeReferents();
  ({ app, clock } = await makeApp(undefined, {}, undefined, { courier, referents }));
  svc = makeContinuity(clock, courier, referents);
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
});
afterAll(() => db.$disconnect());

// Lecture directe du service : le client HTTP expire quand l'horloge saute (inactivité de 60 min).
const status = async () =>
  JSON.parse(JSON.stringify(await svc.continuity.status())) as ContinuityStatus;
const relog = async () => {
  admin = await loginFull(app, owner, clock);
};
const arm = () => admin.call('POST', '/api/v1/continuity/arm');
const goTo = async (iso: string | null) => clock.set(new Date(iso!));
const tokenOf = (i = courier.sent.length - 1) =>
  courier.sent[i]!.text.match(/#t=([A-Za-z0-9_-]+)/)![1]!;
/** Avance jusqu'à l'échéance, passe le scheduler puis la remise : une étape complète. */
async function step() {
  const s = await status();
  await goTo(s.nextDueAt);
  const tick = await svc.continuity.tick();
  const report = await svc.delivery.deliverDue();
  return { tick, report };
}

describe('refus par défaut', () => {
  const routes: [string, string][] = [
    ['GET', '/api/v1/continuity'],
    ['PUT', '/api/v1/continuity/settings'],
    ['POST', '/api/v1/continuity/arm'],
    ['POST', '/api/v1/continuity/disarm'],
    ['POST', '/api/v1/continuity/confirm'],
    ['POST', '/api/v1/continuity/takeover'],
    ['POST', '/api/v1/continuity/maintenance/start'],
    ['POST', '/api/v1/continuity/maintenance/end'],
    ['POST', '/api/v1/continuity/scheduler/unblock'],
    ['GET', '/api/v1/notifications/templates'],
    ['PUT', '/api/v1/notifications/templates/reminder_1'],
    ['DELETE', '/api/v1/notifications/templates/reminder_1'],
    ['POST', '/api/v1/notifications/templates/reminder_1/preview'],
    ['GET', '/api/v1/notifications/test-addresses'],
    ['POST', '/api/v1/notifications/test-addresses'],
    ['POST', '/api/v1/notifications/test-addresses/x/verify'],
    ['DELETE', '/api/v1/notifications/test-addresses/x'],
    ['POST', '/api/v1/notifications/tests'],
    ['POST', '/api/v1/notifications/deliveries/x/result'],
    ['POST', '/api/v1/notifications/deliveries/x/retry'],
    ['GET', '/api/v1/notifications/deliveries'],
    ['GET', '/api/v1/notifications/diagnostics'],
    ['GET', '/api/v1/simulations'],
    ['POST', '/api/v1/simulations'],
    ['GET', '/api/v1/simulations/x'],
    ['POST', '/api/v1/simulations/x/advance'],
    ['POST', '/api/v1/simulations/x/confirm'],
    ['POST', '/api/v1/simulations/x/cancel'],
  ];
  const bodies: Record<string, object> = {
    PUT: { nDays: 30, xDays: 7, sendHour: 9, timeZone: 'Europe/Paris', testEveryDays: 30 },
  };
  it.each(routes)('%s %s sans session : 401', async (method, url) => {
    const body =
      url.endsWith('/templates/reminder_1') && method === 'PUT'
        ? { subject: 's', text: 't', html: 'h' }
        : url.endsWith('/test-addresses')
          ? { email: 'a@b.test' }
          : url.endsWith('/verify')
            ? { code: '123456' }
            : url.endsWith('/result')
              ? { result: 'inbox' }
              : url.endsWith('/tests')
                ? { template: 'all' }
                : url === '/api/v1/simulations'
                  ? { nDays: 3, xDays: 1 }
                  : url.endsWith('/preview') || url.endsWith('/advance')
                    ? {}
                    : bodies[method];
    const res = await client0(method, url, body);
    expect(res.statusCode).toBe(401);
  });
  it('les actions sensibles exigent une réauthentification récente', async () => {
    clock.advance(11 * 60_000);
    for (const [m, u] of [
      ['POST', '/api/v1/continuity/arm'],
      ['POST', '/api/v1/continuity/takeover'],
      ['POST', '/api/v1/continuity/maintenance/start'],
    ] as const) {
      const res = await admin.call(m, u);
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('reauth_required');
    }
  });
});

async function client0(method: string, url: string, body?: unknown) {
  const { client } = await import('../../../test/helpers.js');
  return client(app).call(method as 'GET', url, body);
}

describe('armement et réglages', () => {
  it('état initial : désarmé, N=30, X=7, 09h00 Europe/Paris', async () => {
    const s = await status();
    expect(s).toMatchObject({
      armed: false,
      state: 'STANDBY',
      nDays: 30,
      xDays: 7,
      sendHour: 9,
      timeZone: 'Europe/Paris',
      mailEnabled: true,
    });
  });

  it('refuse l’armement sans transport e-mail', async () => {
    courier.enabled = false;
    const res = await arm();
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('mail_disabled');
  });

  it('arme (premier cycle à J+N), désarme, et refuse d’armer un plan activé', async () => {
    const res = await arm();
    expect(res.statusCode).toBe(200);
    const s = res.json() as ContinuityStatus;
    expect(s.armed).toBe(true);
    expect(s.nextDueAt).toBe('2027-01-04T08:00:00.000Z');
    expect((await admin.call('POST', '/api/v1/continuity/disarm')).json().armed).toBe(false);
    await arm();
    await step();
    await step();
    await step();
    await step();
    expect((await status()).state).toBe('CONTINUITY_ACTIVE');
    await relog();
    const again = await arm();
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('continuity_active');
  });

  it('réglages : valide, recalcule l’échéance en veille, la conserve ensuite', async () => {
    await arm();
    const put = (b: object) => admin.call('PUT', '/api/v1/continuity/settings', b);
    const ok = await put({
      nDays: 10,
      xDays: 2,
      sendHour: 8,
      timeZone: 'Europe/Paris',
      testEveryDays: 5,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().nextDueAt).toBe('2026-12-15T07:00:00.000Z');
    expect(
      (await put({ nDays: 10, xDays: 2, sendHour: 8, timeZone: 'Mars/Olympus', testEveryDays: 5 }))
        .statusCode,
    ).toBe(422);
    expect(
      (await put({ nDays: 0, xDays: 2, sendHour: 8, timeZone: 'Europe/Paris', testEveryDays: 5 }))
        .statusCode,
    ).toBe(422);
    await step();
    await relog();
    const due = (await status()).nextDueAt;
    const later = await put({
      nDays: 20,
      xDays: 3,
      sendHour: 8,
      timeZone: 'Europe/Paris',
      testEveryDays: 5,
    });
    expect(later.json().nextDueAt).toBe(due);
  });
});

describe('cycle nominal J30 / J37 / J44 / J51', () => {
  it('étapes, états, destinataire unique et activation automatique', async () => {
    await arm();
    // Avant l'échéance : rien.
    clock.advance(29 * 86_400_000);
    expect(await svc.continuity.tick()).toEqual({ action: 'none' });
    expect(courier.sent).toHaveLength(0);

    let r = await step();
    expect(r.tick).toMatchObject({ action: 'send', step: 1, enqueued: true });
    expect(r.report.accepted).toBe(1);
    expect(courier.sent[0]).toMatchObject({
      to: EMAIL,
      subject: 'Merci de confirmer que tout va bien',
    });
    expect(courier.sent[0]!.text).toContain('#t=');
    expect(Object.keys(courier.sent[0]!).sort()).toEqual(['html', 'subject', 'text', 'to']);
    let s = await status();
    expect(s.state).toBe('AWAITING_CONFIRMATION');
    expect(s.nextDueAt).toBe('2027-01-11T08:00:00.000Z');

    r = await step();
    expect(r.tick).toMatchObject({ step: 2 });
    expect((await status()).state).toBe('REMINDER_1');
    r = await step();
    expect(r.tick).toMatchObject({ step: 3 });
    s = await status();
    expect(s.state).toBe('REMINDER_2');
    expect(s.nextDueAt).toBe('2027-01-25T08:00:00.000Z');

    referents.people = [
      { email: 'a@proche.test', firstName: 'Alex' },
      { email: 'b@proche.test', firstName: 'Bo' },
    ];
    r = await step();
    expect(r.tick).toEqual({ action: 'activate', notified: 2 });
    expect(r.report.accepted).toBe(2);
    s = await status();
    expect(s.state).toBe('CONTINUITY_ACTIVE');
    expect(s.nextDueAt).toBeNull();
    expect(s.activation).not.toBeNull();
    // Notification individuelle : un message par adresse, sans exposer les autres adresses.
    const notices = courier.sent.slice(-2);
    expect(notices.map((m) => m.to).sort()).toEqual(['a@proche.test', 'b@proche.test']);
    for (const m of notices) expect(m.text + m.html).not.toMatch(/proche\.test/);
    expect(notices.find((m) => m.to === 'a@proche.test')!.text).toContain('Alex');
    // Aucune autre action après activation.
    clock.advance(400 * 86_400_000);
    expect(await svc.continuity.tick()).toEqual({ action: 'none' });
    const audit = (await db.auditEvent.findMany()).map((e) => e.type);
    expect(audit).toContain('continuity.activated');
  });

  it('le scheduler est idempotent : pas de doublon à la même échéance', async () => {
    await arm();
    clock.set(new Date((await status()).nextDueAt!));
    const first = await svc.continuity.tick();
    const second = await svc.continuity.tick();
    expect(first).toMatchObject({ action: 'send', enqueued: true });
    expect(second).toMatchObject({ action: 'send', enqueued: false });
    expect(await db.outbox.count()).toBe(1);
    await svc.delivery.deliverDue();
    await svc.delivery.deliverDue();
    expect(courier.sent).toHaveLength(1);
  });

  it('plan désarmé, sans propriétaire : rien ne part', async () => {
    clock.advance(400 * 86_400_000);
    expect(await svc.continuity.tick()).toEqual({ action: 'idle' });
    await relog();
    await arm();
    await db.owner.updateMany({ data: { setupComplete: false } });
    clock.advance(400 * 86_400_000);
    expect(await svc.continuity.tick()).toEqual({ action: 'none' });
  });
});

describe('pannes SMTP, reprises et incidents', () => {
  it('une erreur SMTP ne compte pas comme demande : l’état n’avance pas, le délai repart de l’envoi effectif', async () => {
    await arm();
    courier.failNext = 1;
    const r = await step();
    expect(r.report).toEqual({ accepted: 0, retried: 1, dead: 0 });
    let s = await status();
    expect(s.state).toBe('STANDBY');
    expect(s.pendingDeliveries).toBe(1);
    // Pas de nouvelle tentative avant le délai de reprise (1 minute).
    expect((await svc.delivery.deliverDue()).accepted).toBe(0);
    clock.advance(3 * 86_400_000);
    expect((await svc.delivery.deliverDue()).accepted).toBe(1);
    s = await status();
    expect(s.state).toBe('AWAITING_CONFIRMATION');
    // L'échéance suivante part de l'envoi effectif (3 jours plus tard), pas de l'échéance théorique.
    expect(s.nextDueAt).toBe('2027-01-14T08:00:00.000Z');
  });

  it('après abandon (incident), relance manuelle possible', async () => {
    await arm();
    courier.failFor.add(EMAIL);
    await step();
    for (let i = 0; i < 8; i++) {
      clock.advance(13 * 3_600_000);
      await svc.delivery.deliverDue();
    }
    const s = await status();
    expect(s.incidents).toBe(1);
    expect(s.state).toBe('STANDBY');
    expect((await db.auditEvent.findMany()).map((e) => e.type)).toContain(
      'notification.delivery_dead',
    );
    await relog();
    const dead = await db.outbox.findFirstOrThrow({ where: { status: 'DEAD' } });
    expect(dead.attempts).toBe(7);
    courier.failFor.clear();
    expect(
      (await admin.call('POST', `/api/v1/notifications/deliveries/${dead.id}/retry`)).statusCode,
    ).toBe(204);
    expect(
      (await admin.call('POST', `/api/v1/notifications/deliveries/${dead.id}/retry`)).statusCode,
    ).toBe(404);
    await svc.delivery.deliverDue();
    expect((await status()).state).toBe('AWAITING_CONFIRMATION');
  });

  it('un envoi interrompu (worker arrêté) est repris après le délai de garde', async () => {
    await arm();
    clock.set(new Date((await status()).nextDueAt!));
    await svc.continuity.tick();
    await db.outbox.updateMany({ data: { status: 'SENDING', lockedAt: clock.now() } });
    expect((await svc.delivery.deliverDue()).accepted).toBe(0);
    clock.advance(11 * 60_000);
    expect((await svc.delivery.deliverDue()).accepted).toBe(1);
  });

  it('longue interruption : une seule étape, jamais toutes les relances d’un coup', async () => {
    await arm();
    clock.advance(200 * 86_400_000);
    expect(await svc.continuity.tick()).toMatchObject({ step: 1 });
    await svc.delivery.deliverDue();
    expect(await svc.continuity.tick()).toEqual({ action: 'none' });
    expect(courier.sent).toHaveLength(1);
    const s = await status();
    expect(new Date(s.nextDueAt!).getTime()).toBeGreaterThan(clock.now().getTime());
  });
});

describe('confirmation', () => {
  async function awaiting() {
    await arm();
    await step();
    return tokenOf();
  }

  it('POST avec jeton : remet le cycle à zéro et invalide anciens jetons et relances', async () => {
    const token = await awaiting();
    const before = await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } });
    const res = await client0('POST', '/api/v1/confirmation', { token });
    expect(res.statusCode).toBe(200);
    const s = await status();
    expect(s.state).toBe('STANDBY');
    expect(s.lastConfirmationAt).toBe(clock.now().toISOString());
    const after = await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } });
    expect(after.cycleId).not.toBe(before.cycleId);
    // Usage unique et ancien cycle : même refus.
    expect((await client0('POST', '/api/v1/confirmation', { token })).statusCode).toBe(404);
  });

  it('une relance en attente d’un cycle confirmé est annulée', async () => {
    await arm();
    clock.set(new Date((await status()).nextDueAt!));
    await svc.continuity.tick();
    await relog();
    await admin.call('POST', '/api/v1/continuity/confirm');
    expect((await db.outbox.findFirstOrThrow()).status).toBe('CANCELLED');
    expect((await svc.delivery.deliverDue()).accepted).toBe(0);
  });

  it('jetons invalides, inconnus ou mal formés : refus identique, sans détail', async () => {
    await awaiting();
    for (const token of ['a'.repeat(43), 'court']) {
      const res = await client0('POST', '/api/v1/confirmation', { token });
      expect([404, 422]).toContain(res.statusCode);
    }
    expect((await client0('POST', '/api/v1/confirmation', {})).statusCode).toBe(422);
  });

  it('confirmation manuelle depuis l’administration', async () => {
    await awaiting();
    await relog();
    const res = await admin.call('POST', '/api/v1/continuity/confirm');
    expect(res.json().state).toBe('STANDBY');
    expect((await db.auditEvent.findMany()).map((e) => e.type)).toContain('continuity.confirmed');
  });

  it('après activation : une confirmation tardive ne révoque rien (409), le jeton est déjà révoqué', async () => {
    const token = await awaiting();
    await step();
    await step();
    await step();
    expect((await status()).state).toBe('CONTINUITY_ACTIVE');
    expect((await client0('POST', '/api/v1/confirmation', { token })).statusCode).toBe(404);
    await relog();
    const manual = await admin.call('POST', '/api/v1/continuity/confirm');
    expect(manual.statusCode).toBe(409);
    expect(manual.json().code).toBe('continuity_active');
  });

  it('confirmation simultanée à l’activation : une seule issue cohérente', async () => {
    await arm();
    await step();
    await step();
    await step();
    const token = tokenOf();
    const due = new Date((await status()).nextDueAt!);
    clock.set(due);
    const [tick, confirm] = await Promise.all([
      svc.continuity.tick(),
      svc.continuity.confirmWithToken(token, 'corr-1').then(
        () => 'ok',
        () => 'refused',
      ),
    ]);
    const s = await status();
    if (s.state === 'CONTINUITY_ACTIVE') {
      expect(tick.action).toBe('activate');
      expect(confirm).toBe('refused');
    } else {
      expect(s.state).toBe('STANDBY');
      expect(confirm).toBe('ok');
    }
    expect(await db.activation.count()).toBe(s.state === 'CONTINUITY_ACTIVE' ? 1 : 0);
  });
});

describe('reprise de contrôle', () => {
  it('refusée hors activation ; sinon désactive, ferme les accès, notifie et ouvre un nouveau cycle', async () => {
    expect((await admin.call('POST', '/api/v1/continuity/takeover')).statusCode).toBe(409);
    await arm();
    await step();
    await step();
    await step();
    referents.people = [{ email: 'a@proche.test', firstName: 'Alex' }];
    await step();
    await relog();
    const before = (await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } })).cycleId;
    const res = await admin.call('POST', '/api/v1/continuity/takeover');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: 'STANDBY', activation: null });
    expect(referents.revoked).toBe(1);
    expect((await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } })).cycleId).not.toBe(
      before,
    );
    expect((await db.activation.findFirstOrThrow()).endedAt).not.toBeNull();
    await svc.delivery.deliverDue();
    expect(courier.sent.at(-1)!.to).toBe('a@proche.test');
    expect(courier.sent.at(-1)!.subject).toContain('repris le contrôle');
    // Un nouveau cycle peut s'activer à nouveau : l'historique des activations est conservé.
    await step();
    await step();
    await step();
    await step();
    expect(await db.activation.count()).toBe(2);
  });
});

describe('maintenance et blocage du scheduler', () => {
  it('suspend les échéances et les décale de la durée de la maintenance', async () => {
    await arm();
    const due = new Date((await status()).nextDueAt!);
    expect((await admin.call('POST', '/api/v1/continuity/maintenance/end')).statusCode).toBe(409);
    expect((await admin.call('POST', '/api/v1/continuity/maintenance/start')).statusCode).toBe(200);
    expect((await admin.call('POST', '/api/v1/continuity/maintenance/start')).statusCode).toBe(409);
    clock.set(new Date(due.getTime() + 2 * 86_400_000));
    expect(await svc.continuity.tick()).toEqual({ action: 'idle' });
    await relog();
    const ended = await admin.call('POST', '/api/v1/continuity/maintenance/end');
    expect(ended.json().maintenanceStartedAt).toBeNull();
    const shifted = new Date(ended.json().nextDueAt);
    expect(shifted.getTime()).toBeGreaterThan(due.getTime() + 2 * 86_400_000 - 1);
    expect(await svc.continuity.tick()).toEqual({ action: 'none' });
  });

  it('scheduler bloqué (restauration) : inactif jusqu’au déblocage habilité', async () => {
    await arm();
    await db.continuitySettings.update({ where: { id: 1 }, data: { schedulerBlocked: true } });
    clock.advance(100 * 86_400_000);
    expect(await svc.continuity.tick()).toEqual({ action: 'idle' });
    expect((await status()).schedulerBlocked).toBe(true);
    await relog();
    const res = await admin.call('POST', '/api/v1/continuity/scheduler/unblock');
    expect(res.json().schedulerBlocked).toBe(false);
    expect(await svc.continuity.tick()).toMatchObject({ action: 'send' });
  });
});

describe('tests de délivrabilité périodiques', () => {
  it('envoyés aux seules adresses de test vérifiées, à la fréquence configurée', async () => {
    await arm();
    await db.testAddress.create({
      data: { email: 'boite-test@exemple.test', verifiedAt: new Date() },
    });
    await db.testAddress.create({ data: { email: 'non-verifiee@exemple.test' } });
    await svc.continuity.tick();
    await svc.delivery.deliverDue();
    expect(courier.sent.map((m) => m.to)).toEqual(['boite-test@exemple.test']);
    expect(courier.sent[0]!.subject).not.toContain('[SIMULATION]');
    // Pas de nouveau test avant la fréquence configurée (30 jours).
    clock.advance(10 * 86_400_000);
    await svc.continuity.tick();
    expect(await db.outbox.count({ where: { isTest: true } })).toBe(1);
    clock.advance(21 * 86_400_000);
    await svc.continuity.tick();
    expect(await db.outbox.count({ where: { isTest: true } })).toBe(2);
    expect((await status()).spamCheckDue).toBe(true);
  });

  it('sans adresse de test vérifiée : aucun envoi', async () => {
    await arm();
    await svc.continuity.tick();
    expect(await db.outbox.count()).toBe(0);
  });
});
