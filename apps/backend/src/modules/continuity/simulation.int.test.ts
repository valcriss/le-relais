import type { SimulationView } from '@relais/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMAIL,
  FakeReferents,
  RecordingCourier,
  type Client,
  type FakeClock,
  type SeededOwner,
  client,
  db,
  loginFull,
  makeApp,
  makeContinuity,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';

const TEST_BOX = 'boite-test@exemple.test';
const OTHER_BOX = 'seconde-boite-test@exemple.test';

let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;
let courier: RecordingCourier;
let svc: ReturnType<typeof makeContinuity>;

beforeEach(async () => {
  await resetDb();
  courier = new RecordingCourier();
  const referents = new FakeReferents();
  ({ app, clock } = await makeApp(undefined, {}, undefined, { courier, referents }));
  svc = makeContinuity(clock, courier, referents);
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
});
afterAll(() => db.$disconnect());

const verify = (email = TEST_BOX) =>
  db.testAddress.create({ data: { email, verifiedAt: new Date() } });
const create = async (nDays = 5, xDays = 2) => {
  const res = await admin.call('POST', '/api/v1/simulations', { nDays, xDays });
  expect(res.statusCode).toBe(201);
  return res.json() as SimulationView;
};
const advance = (id: string, body: object = { toNextDeadline: true }) =>
  admin.call('POST', `/api/v1/simulations/${id}/advance`, body);
const view = async (id: string) =>
  (await admin.call('GET', `/api/v1/simulations/${id}`)).json() as SimulationView;
const simToken = (i = courier.sent.length - 1) =>
  courier.sent[i]!.text.match(/#t=([A-Za-z0-9_-]+)/)![1]!;

describe('blocage sans adresse de test (SIM-004)', () => {
  it('aucune adresse vérifiée : la simulation est refusée', async () => {
    await db.testAddress.create({ data: { email: TEST_BOX } }); // non vérifiée
    const res = await admin.call('POST', '/api/v1/simulations', { nDays: 5, xDays: 2 });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('no_test_address');
    expect(courier.sent).toHaveLength(0);
  });

  it('adresse de test coïncidant avec un destinataire réel (propriétaire ou contact) : refusée', async () => {
    await verify(EMAIL.toUpperCase());
    expect(
      (await admin.call('POST', '/api/v1/simulations', { nDays: 5, xDays: 2 })).json().code,
    ).toBe('allowlist_overlaps_real');
    await db.testAddress.deleteMany();
    await db.contact.create({ data: { name: 'Contact', emails: [TEST_BOX] } });
    await verify();
    expect(
      (await admin.call('POST', '/api/v1/simulations', { nDays: 5, xDays: 2 })).statusCode,
    ).toBe(409);
  });

  it('fuseau du plan invalide : refus de validation', async () => {
    await verify();
    await svc.continuity.status();
    await db.continuitySettings.update({ where: { id: 1 }, data: { timeZone: 'Nulle/Part' } });
    expect(
      (await admin.call('POST', '/api/v1/simulations', { nDays: 5, xDays: 2 })).statusCode,
    ).toBe(422);
  });

  it('au plus cinq simulations en cours', async () => {
    await verify();
    for (let i = 0; i < 5; i++) await create();
    const res = await admin.call('POST', '/api/v1/simulations', { nDays: 5, xDays: 2 });
    expect(res.json().code).toBe('too_many_simulations');
  });
});

describe('cycle complet simulé sans effet réel', () => {
  it('trois e-mails puis activation : uniquement vers l’allowlist, plan réel intact', async () => {
    await verify();
    await verify(OTHER_BOX);
    await svc.continuity.status();
    const realBefore = JSON.stringify(
      await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } }),
    );
    const sim = await create();
    expect(sim.allowlist.sort()).toEqual([TEST_BOX, OTHER_BOX]);

    const states: string[] = [];
    for (let i = 0; i < 4; i++) states.push((await (await advance(sim.id)).json()).state);
    expect(states).toEqual([
      'AWAITING_CONFIRMATION',
      'REMINDER_1',
      'REMINDER_2',
      'CONTINUITY_ACTIVE',
    ]);

    // 2 adresses × 4 messages ; aucun hors allowlist, jamais le propriétaire.
    expect(courier.sent).toHaveLength(8);
    for (const m of courier.sent) {
      expect([TEST_BOX, OTHER_BOX]).toContain(m.to);
      expect(m.to).not.toBe(EMAIL);
      expect(m.subject.startsWith('[SIMULATION]')).toBe(true);
      expect(m.text).toContain('[SIMULATION]');
      expect(m.html).toContain('[SIMULATION]');
      expect(m.text + m.html).not.toMatch(
        /https:\/\/(?!exemple\.invalid)[a-z.]+\/(?!simulation)confirmation/,
      );
      expect(Object.keys(m).sort()).toEqual(['html', 'subject', 'text', 'to']);
    }
    expect(courier.sent[0]!.text).toContain('http://localhost:4200/simulation/confirmation#t=');

    const done = await view(sim.id);
    expect(done.status).toBe('COMPLETED');
    expect(done.events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['started', 'clock', 'email_1', 'email_2', 'email_3', 'activated']),
    );
    expect(
      done.deliveries.every(
        (d) => d.status === 'ACCEPTED' && d.used !== null && d.intended !== d.used,
      ),
    ).toBe(true);
    expect(done.deliveries.at(-1)!.intended).toBe('referent-simule@simulation.invalid');

    // Aucun effet réel : plan, file réelle, jetons réels, activations.
    expect(
      JSON.stringify(await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } })),
    ).toBe(realBefore);
    expect(await db.outbox.count({ where: { simulationId: null } })).toBe(0);
    expect(await db.activation.count()).toBe(0);
    expect(await db.confirmationToken.count({ where: { simulationId: null } })).toBe(0);
    expect((await advance(sim.id)).json().code).toBe('simulation_ended');
  });

  it('avance l’horloge virtuelle en jours ; le contexte survit au redémarrage (SIM-007)', async () => {
    await verify();
    const sim = await create(5, 2);
    const first = (await advance(sim.id, { days: 3 })).json() as SimulationView;
    expect(first.state).toBe('STANDBY');
    expect(new Date(first.virtualNow).getTime() - clock.now().getTime()).toBe(3 * 86_400_000);
    // « Redémarrage » : nouvelle instance de l'application, même base.
    const second = await makeApp(clock, {}, undefined, { courier });
    const admin2 = await loginFull(second.app, owner, clock);
    const res = await admin2.call('POST', `/api/v1/simulations/${sim.id}/advance`, {
      toNextDeadline: true,
    });
    expect(res.json().state).toBe('AWAITING_CONFIRMATION');
    expect((await admin2.call('GET', '/api/v1/simulations')).json().simulations).toHaveLength(1);
  });

  it('erreur SMTP : l’étape n’avance pas, reprise puis avancement', async () => {
    await verify();
    const sim = await create();
    courier.failNext = 1;
    const res = (await advance(sim.id)).json() as SimulationView;
    expect(res.state).toBe('STANDBY');
    expect(res.deliveries[0]).toMatchObject({ status: 'FAILED' });
    clock.advance(2 * 60_000);
    await svc.delivery.deliverDue();
    expect((await view(sim.id)).state).toBe('AWAITING_CONFIRMATION');
  });

  it('une échéance dépassée n’est pas rejouée en arrière (horloge jamais reculée)', async () => {
    await verify();
    const sim = await create(5, 2);
    courier.failNext = 1;
    await advance(sim.id, { days: 10 });
    const res = (await advance(sim.id)).json() as SimulationView;
    expect(new Date(res.virtualNow).getTime()).toBeGreaterThanOrEqual(
      clock.now().getTime() + 10 * 86_400_000,
    );
  });
});

describe('jetons de simulation (SIM-010) et confirmation', () => {
  it('le lien reçu en simulation confirme la simulation, une seule fois, et jamais le plan réel', async () => {
    await verify();
    await svc.continuity.status();
    const realBefore = JSON.stringify(
      await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } }),
    );
    const sim = await create();
    await advance(sim.id);
    const token = simToken();
    // Le même jeton est refusé par la route réelle, sans aucun effet.
    expect((await client(app).call('POST', '/api/v1/confirmation', { token })).statusCode).toBe(
      404,
    );
    expect((await view(sim.id)).state).toBe('AWAITING_CONFIRMATION');
    const ok = await client(app).call('POST', '/api/v1/simulation-confirmation', { token });
    expect(ok.statusCode).toBe(200);
    const after = await view(sim.id);
    expect(after.state).toBe('STANDBY');
    expect(after.events.map((e) => e.type)).toContain('confirmed');
    expect(
      (await client(app).call('POST', '/api/v1/simulation-confirmation', { token })).statusCode,
    ).toBe(404);
    expect(
      JSON.stringify(await db.continuitySettings.findUniqueOrThrow({ where: { id: 1 } })),
    ).toBe(realBefore);
  });

  it('un jeton réel est refusé par la route de simulation', async () => {
    const real = makeContinuity(clock, courier);
    await real.continuity.arm({ ownerId: owner.id, correlationId: 'c' });
    clock.set(new Date((await real.continuity.status()).nextDueAt!));
    await real.continuity.tick();
    await real.delivery.deliverDue();
    const token = simToken();
    expect(
      (await client(app).call('POST', '/api/v1/simulation-confirmation', { token })).statusCode,
    ).toBe(404);
    expect((await real.continuity.status()).state).toBe('AWAITING_CONFIRMATION');
  });

  it('jeton de simulation d’une simulation annulée ou d’un ancien cycle : refusé', async () => {
    await verify();
    const sim = await create();
    await advance(sim.id);
    const token = simToken();
    await admin.call('POST', `/api/v1/simulations/${sim.id}/confirm`);
    expect(
      (await client(app).call('POST', '/api/v1/simulation-confirmation', { token })).statusCode,
    ).toBe(404);
    await advance(sim.id);
    const token2 = simToken();
    await admin.call('POST', `/api/v1/simulations/${sim.id}/cancel`);
    expect(
      (await client(app).call('POST', '/api/v1/simulation-confirmation', { token: token2 }))
        .statusCode,
    ).toBe(404);
  });
});

describe('administration d’une simulation', () => {
  it('confirmation manuelle, annulation, états terminés, introuvable', async () => {
    await verify();
    const sim = await create();
    await advance(sim.id);
    expect((await admin.call('POST', `/api/v1/simulations/${sim.id}/confirm`)).json().state).toBe(
      'STANDBY',
    );
    const cancelled = await admin.call('POST', `/api/v1/simulations/${sim.id}/cancel`);
    expect(cancelled.json().status).toBe('CANCELLED');
    for (const path of ['confirm', 'cancel']) {
      expect((await admin.call('POST', `/api/v1/simulations/${sim.id}/${path}`)).json().code).toBe(
        'simulation_ended',
      );
    }
    expect((await advance(sim.id)).json().code).toBe('simulation_ended');
    for (const [m, p] of [
      ['GET', ''],
      ['POST', '/advance'],
      ['POST', '/confirm'],
      ['POST', '/cancel'],
    ] as const) {
      expect(
        (
          await admin.call(
            m,
            `/api/v1/simulations/unknown${p}`,
            m === 'POST' && p === '/advance' ? {} : undefined,
          )
        ).statusCode,
      ).toBe(404);
    }
  });

  it('une confirmation manuelle est refusée une fois la simulation activée', async () => {
    await verify();
    const sim = await create(2, 1);
    for (let i = 0; i < 4; i++) await advance(sim.id);
    expect((await admin.call('POST', `/api/v1/simulations/${sim.id}/confirm`)).json().code).toBe(
      'simulation_ended',
    );
  });

  it('validation de l’avance : jours obligatoires, plage, échéance requise', async () => {
    await verify();
    const sim = await create();
    expect((await advance(sim.id, {})).statusCode).toBe(422);
    expect((await advance(sim.id, { days: 0 })).statusCode).toBe(422);
    expect((await advance(sim.id, { days: 401 })).statusCode).toBe(422);
    await db.simulation.update({ where: { id: sim.id }, data: { nextDueAt: null } });
    expect((await advance(sim.id)).json().code).toBe('no_deadline');
  });
});

describe('contrôle final d’isolation avant SMTP (SIM-002, SIM-003, SIM-004)', () => {
  async function tampered(data: Record<string, unknown>, simData: Record<string, unknown> = {}) {
    await verify();
    const sim = await create();
    if (Object.keys(simData).length)
      await db.simulation.update({ where: { id: sim.id }, data: simData });
    const row = await db.outbox.create({
      data: {
        idempotencyKey: `x:${Math.random()}`,
        templateKey: 'reminder_1',
        recipient: EMAIL,
        simulationId: sim.id,
        cycleId: 'cycle-x',
        nextAttemptAt: clock.now(),
        ...data,
      },
    });
    const report = await svc.delivery.deliverDue();
    return { row: await db.outbox.findUniqueOrThrow({ where: { id: row.id } }), report };
  }

  it('destinataire effectif = propriétaire : bloqué, rien n’est envoyé', async () => {
    const { row, report } = await tampered({ usedRecipient: EMAIL });
    expect(row).toMatchObject({ status: 'DEAD', lastError: 'isolation:real_recipient' });
    expect(report.dead).toBe(1);
    expect(courier.sent).toHaveLength(0);
  });

  it('destinataire hors allowlist : bloqué', async () => {
    const { row } = await tampered({ usedRecipient: 'inconnu@exemple.test' });
    expect(row).toMatchObject({ status: 'DEAD', lastError: 'isolation:not_allowlisted' });
    expect(courier.sent).toHaveLength(0);
  });

  it('aucun destinataire effectif : bloqué', async () => {
    const { row } = await tampered({});
    expect(row.lastError).toBe('isolation:no_allowlist');
    expect(courier.sent).toHaveLength(0);
  });

  it('allowlist contaminée par une adresse réelle : bloquée à chaque envoi', async () => {
    const { row } = await tampered({ usedRecipient: TEST_BOX }, { allowlist: [TEST_BOX, EMAIL] });
    expect(row.lastError).toBe('isolation:real_recipient');
    expect(courier.sent).toHaveLength(0);
  });

  it('contact ajouté après coup sur l’adresse de test : bloqué (liste réelle relue à chaque envoi)', async () => {
    await verify();
    const sim = await create();
    await db.contact.create({ data: { name: 'Nouveau', emails: [TEST_BOX.toUpperCase()] } });
    const res = (await advance(sim.id)).json() as SimulationView;
    expect(res.deliveries[0]!.error).toBe('isolation:real_recipient');
    expect(courier.sent).toHaveLength(0);
  });

  it('simulation annulée ou inexistante : l’envoi est annulé, jamais routé en réel', async () => {
    const missing = await db.outbox.create({
      data: {
        idempotencyKey: 'm',
        templateKey: 'reminder_1',
        recipient: EMAIL,
        simulationId: 'absente',
        cycleId: 'c',
        nextAttemptAt: clock.now(),
      },
    });
    await svc.delivery.deliverDue();
    expect((await db.outbox.findUniqueOrThrow({ where: { id: missing.id } })).status).toBe(
      'CANCELLED',
    );
    expect(courier.sent).toHaveLength(0);
  });

  it('un envoi réel vers une adresse qui n’est pas un destinataire réel est bloqué', async () => {
    const row = await db.outbox.create({
      data: {
        idempotencyKey: 'r',
        templateKey: 'reminder_1',
        recipient: 'etranger@exemple.test',
        cycleId: 'c',
        nextAttemptAt: clock.now(),
      },
    });
    await svc.delivery.deliverDue();
    expect(await db.outbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      status: 'DEAD',
      lastError: 'isolation:not_allowlisted',
    });
    expect(courier.sent).toHaveLength(0);
  });

  it('un test de délivrabilité vers une adresse devenue réelle ou non vérifiée est bloqué', async () => {
    await verify();
    await db.testAddress.create({ data: { email: 'pas-verifiee@exemple.test' } });
    const base = { templateKey: 'delivery_test', isTest: true, nextAttemptAt: clock.now() };
    const a = await db.outbox.create({
      data: { idempotencyKey: 'ta', recipient: 'pas-verifiee@exemple.test', ...base },
    });
    await db.contact.create({ data: { name: 'N', emails: [TEST_BOX] } });
    const b = await db.outbox.create({
      data: { idempotencyKey: 'tb', recipient: TEST_BOX, ...base },
    });
    await svc.delivery.deliverDue();
    expect((await db.outbox.findUniqueOrThrow({ where: { id: a.id } })).lastError).toBe(
      'isolation:no_allowlist',
    );
    expect((await db.outbox.findUniqueOrThrow({ where: { id: b.id } })).lastError).toBe(
      'isolation:real_recipient',
    );
    expect(courier.sent).toHaveLength(0);
  });

  it('contraintes SQL : pas de simulation test, pas de destinataire de simulation sur un envoi réel, jetons liés à un envoi', async () => {
    const base = { templateKey: 'reminder_1', recipient: EMAIL, nextAttemptAt: new Date() };
    await expect(
      db.outbox.create({ data: { ...base, idempotencyKey: 'c1', usedRecipient: TEST_BOX } }),
    ).rejects.toThrow();
    await expect(
      db.outbox.create({ data: { ...base, idempotencyKey: 'c2', simulationId: 's' } }),
    ).rejects.toThrow();
    await expect(
      db.outbox.create({
        data: { ...base, idempotencyKey: 'c3', simulationId: 's', cycleId: 'c', isTest: true },
      }),
    ).rejects.toThrow();
    await expect(
      db.confirmationToken.create({ data: { tokenHash: 'h', cycleId: 'c', simulationId: 's' } }),
    ).rejects.toThrow();
  });
});

describe('concurrence plan réel / simulation', () => {
  it('le scheduler réel et une simulation avancent sans s’influencer', async () => {
    await verify();
    const real = makeContinuity(clock, courier);
    await real.continuity.arm({ ownerId: owner.id, correlationId: 'c' });
    const sim = await create(5, 2);
    clock.set(new Date((await real.continuity.status()).nextDueAt!));
    admin = await loginFull(app, owner, clock);
    const [tick, res] = await Promise.all([real.continuity.tick(), advance(sim.id)]);
    await real.delivery.deliverDue();
    expect(tick).toMatchObject({ action: 'send', step: 1 });
    expect(res.statusCode).toBe(200);
    expect((await real.continuity.status()).state).toBe('AWAITING_CONFIRMATION');
    expect((await view(sim.id)).state).toBe('AWAITING_CONFIRMATION');
    expect(courier.sent.filter((m) => m.to === EMAIL)).toHaveLength(1);
    // Vers la boîte de test : la simulation (préfixée) et le test de délivrabilité périodique, rien d'autre.
    const toBox = courier.sent.filter((m) => m.to === TEST_BOX);
    expect(toBox.filter((m) => m.subject.startsWith('[SIMULATION]'))).toHaveLength(1);
    expect(
      toBox.filter((m) => !m.subject.startsWith('[SIMULATION]')).map((m) => m.subject),
    ).toEqual(['Test de délivrabilité Le Relais']);
  });
});
