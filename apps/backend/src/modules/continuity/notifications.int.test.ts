import type { DeliveryView, Diagnostics, TemplateView, TestAddressView } from '@relais/contracts';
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
import { disabledCourier } from './infrastructure/courier.js';

const BOX = 'boite-test@exemple.test';

let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;
let courier: RecordingCourier;
let svc: ReturnType<typeof makeContinuity>;

async function boot(
  overrides: Parameters<typeof makeApp>[1] = {},
  resolver?: (n: string) => Promise<string[][]>,
) {
  await resetDb();
  courier = new RecordingCourier();
  const referents = new FakeReferents();
  ({ app, clock } = await makeApp(undefined, overrides, undefined, {
    courier,
    referents,
    ...(resolver ? { resolver } : {}),
  }));
  svc = makeContinuity(clock, courier, referents);
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
}
beforeEach(() => boot());
afterAll(() => db.$disconnect());

const code = () => courier.sent.at(-1)!.text.match(/: (\d{6})/)![1]!;
const addBox = async (email = BOX) => {
  const res = await admin.call('POST', '/api/v1/notifications/test-addresses', { email });
  expect(res.statusCode).toBe(201);
  return res.json() as TestAddressView;
};
const verifyBox = async (id: string, c: string) =>
  admin.call('POST', `/api/v1/notifications/test-addresses/${id}/verify`, { code: c });

describe('modèles', () => {
  it('liste les sept modèles par défaut avec leurs variables autorisées', async () => {
    const list = (await admin.call('GET', '/api/v1/notifications/templates')).json()
      .templates as TemplateView[];
    expect(list.map((t) => t.key)).toEqual([
      'confirmation_request',
      'reminder_1',
      'reminder_2',
      'activation_notice',
      'takeover_notice',
      'delivery_test',
      'test_address_verify',
    ]);
    expect(list.every((t) => !t.customized && t.version === 0)).toBe(true);
    expect(list[0]!.variables).toContain('confirmation.url');
  });

  it('modifie, versionne et rétablit ; refuse variable inconnue et HTML actif', async () => {
    const put = (key: string, b: object) =>
      admin.call('PUT', `/api/v1/notifications/templates/${key}`, b);
    const body = {
      subject: 'Bonjour {{owner.firstName}}',
      text: 'Texte {{absence.days}}',
      html: '<p>{{absence.days}}</p>',
    };
    const first = (await put('reminder_1', body)).json() as TemplateView;
    expect(first).toMatchObject({
      customized: true,
      version: 1,
      subject: 'Bonjour {{owner.firstName}}',
    });
    expect((await put('reminder_1', body)).json().version).toBe(2);
    expect((await put('reminder_1', { ...body, text: '{{secret.token}}' })).statusCode).toBe(422);
    expect((await put('reminder_1', { ...body, html: '<script>1</script>' })).statusCode).toBe(422);
    expect((await put('inconnu', body)).statusCode).toBe(404);
    const reset = (
      await admin.call('DELETE', '/api/v1/notifications/templates/reminder_1')
    ).json() as TemplateView;
    expect(reset).toMatchObject({ customized: false, version: 0 });
  });

  it('un modèle personnalisé est utilisé à l’envoi, valeurs échappées en HTML', async () => {
    await db.owner.updateMany({ data: { firstName: '<b>Cam</b>' } });
    await admin.call('PUT', '/api/v1/notifications/templates/confirmation_request', {
      subject: 'Salut {{owner.firstName}}',
      text: 'T {{confirmation.url}}',
      html: '<i>{{owner.firstName}}</i>{{confirmation.url}}',
    });
    const real = makeContinuity(clock, courier);
    await real.continuity.arm({ ownerId: owner.id, correlationId: 'c' });
    clock.set(new Date((await real.continuity.status()).nextDueAt!));
    await real.continuity.tick();
    await real.delivery.deliverDue();
    const m = courier.sent[0]!;
    expect(m.subject).toBe('Salut <b>Cam</b>');
    expect(m.html).toContain('<i>&#60;b&#62;Cam&#60;/b&#62;</i>');
  });

  it('aperçu avec données fictives : brouillon ou modèle courant, jamais d’envoi', async () => {
    const draft = await admin.call('POST', '/api/v1/notifications/templates/reminder_1/preview', {
      subject: 'Bonjour {{owner.firstName}}',
    });
    expect(draft.json().subject).toBe('Bonjour Camille');
    const current = await admin.call(
      'POST',
      '/api/v1/notifications/templates/reminder_1/preview',
      {},
    );
    expect(current.json().text).toContain('https://exemple.invalid/confirmation#fictif');
    expect(
      (
        await admin.call('POST', '/api/v1/notifications/templates/reminder_1/preview', {
          text: '{{x}}',
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (await admin.call('POST', '/api/v1/notifications/templates/zzz/preview', {})).statusCode,
    ).toBe(404);
    expect(courier.sent).toHaveLength(0);
  });
});

describe('adresses de test', () => {
  it('ajout : code envoyé à l’adresse, vérification, listage, suppression', async () => {
    const added = await addBox();
    expect(added).toMatchObject({ email: BOX, verified: false });
    expect(courier.sent[0]!.to).toBe(BOX);
    expect(await db.testAddress.findFirstOrThrow()).toMatchObject({ verifiedAt: null });
    expect((await verifyBox(added.id, '000000')).statusCode).toBe(422);
    const ok = await verifyBox(added.id, code());
    expect(ok.json()).toMatchObject({ verified: true });
    expect((await verifyBox(added.id, code())).json().verified).toBe(true);
    expect(
      (await admin.call('GET', '/api/v1/notifications/test-addresses')).json().addresses,
    ).toEqual([{ id: added.id, email: BOX, verified: true }]);
    expect(
      (await admin.call('DELETE', `/api/v1/notifications/test-addresses/${added.id}`)).statusCode,
    ).toBe(204);
    expect(
      (await admin.call('DELETE', `/api/v1/notifications/test-addresses/${added.id}`)).statusCode,
    ).toBe(404);
    expect((await db.auditEvent.findMany()).map((e) => e.type)).toEqual(
      expect.arrayContaining([
        'notification.test_address_added',
        'notification.test_address_verified',
      ]),
    );
  });

  it('refuse une adresse réelle (propriétaire ou contact, casse ignorée)', async () => {
    const res = await admin.call('POST', '/api/v1/notifications/test-addresses', {
      email: EMAIL.toUpperCase(),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('real_recipient');
    await db.contact.create({ data: { name: 'C', emails: [BOX] } });
    expect(
      (await admin.call('POST', '/api/v1/notifications/test-addresses', { email: BOX })).json()
        .code,
    ).toBe('real_recipient');
    expect(courier.sent).toHaveLength(0);
  });

  it('sans transport e-mail : refusé ; panne à l’envoi du code : 502', async () => {
    courier.enabled = false;
    expect(
      (await admin.call('POST', '/api/v1/notifications/test-addresses', { email: BOX })).json()
        .code,
    ).toBe('mail_disabled');
    courier.enabled = true;
    courier.failNext = 1;
    const res = await admin.call('POST', '/api/v1/notifications/test-addresses', { email: BOX });
    expect(res.statusCode).toBe(502);
    expect(res.json().code).toBe('mail_failed');
  });

  it('code : cinq essais, expiration, nouvel envoi, adresse déjà vérifiée, inconnue, limite', async () => {
    const a = await addBox();
    for (let i = 0; i < 5; i++) expect((await verifyBox(a.id, '000000')).statusCode).toBe(422);
    expect((await verifyBox(a.id, code())).json().code).toBe('code_expired');
    // Nouvel envoi sur la même adresse : nouveau code, compteur remis à zéro.
    await addBox();
    expect((await verifyBox(a.id, code())).statusCode).toBe(200);
    expect(
      (await admin.call('POST', '/api/v1/notifications/test-addresses', { email: BOX })).json()
        .code,
    ).toBe('already_verified');
    const b = await addBox('autre@exemple.test');
    clock.advance(16 * 60_000);
    admin = await loginFull(app, owner, clock);
    expect((await verifyBox(b.id, code())).json().code).toBe('code_expired');
    expect((await verifyBox('inconnu', '123456')).statusCode).toBe(404);
    await db.testAddress.deleteMany();
    await db.testAddress.createMany({
      data: Array.from({ length: 10 }, (_, i) => ({ email: `t${i}@exemple.test` })),
    });
    expect(
      (
        await admin.call('POST', '/api/v1/notifications/test-addresses', {
          email: 'onze@exemple.test',
        })
      ).json().code,
    ).toBe('too_many_test_addresses');
  });
});

describe('tests de délivrabilité', () => {
  const run = (template: string) => admin.call('POST', '/api/v1/notifications/tests', { template });
  const verified = () => db.testAddress.create({ data: { email: BOX, verifiedAt: new Date() } });

  it('bloqué sans adresse de test vérifiée', async () => {
    expect((await run('all')).json().code).toBe('no_test_address');
    await db.testAddress.create({ data: { email: BOX } });
    expect((await run('all')).statusCode).toBe(409);
  });

  it('tous les modèles vers l’adresse de test, sans préfixe, jamais vers le propriétaire', async () => {
    await verified();
    const res = await run('all');
    expect(res.statusCode).toBe(202);
    expect(res.json().enqueued).toBe(6);
    await svc.delivery.deliverDue();
    expect(courier.sent).toHaveLength(6);
    expect(courier.sent.every((m) => m.to === BOX && !m.subject.startsWith('[SIMULATION]'))).toBe(
      true,
    );
    // Données fictives et aucun jeton réel : l'état du plan n'est pas touché.
    expect(courier.sent.every((m) => !/#t=/.test(m.text))).toBe(true);
    expect(await db.confirmationToken.count()).toBe(0);
    expect((await svc.continuity.status()).state).toBe('STANDBY');
  });

  it('un modèle, résultat manuel enregistré, rappel spam levé', async () => {
    await verified();
    expect((await run('reminder_1')).json().enqueued).toBe(1);
    await svc.delivery.deliverDue();
    const [row] = (
      await admin.call('GET', '/api/v1/notifications/deliveries?scope=test&limit=5')
    ).json().deliveries as DeliveryView[];
    expect(row).toMatchObject({
      status: 'ACCEPTED',
      isTest: true,
      testResult: null,
      recipient: BOX,
    });
    expect((await svc.continuity.status()).spamCheckDue).toBe(true);
    const res = await admin.call('POST', `/api/v1/notifications/deliveries/${row!.id}/result`, {
      result: 'spam',
    });
    expect(res.statusCode).toBe(204);
    expect(
      (await admin.call('GET', '/api/v1/notifications/deliveries?scope=test')).json().deliveries[0]
        .testResult,
    ).toBe('spam');
    expect((await svc.continuity.status()).spamCheckDue).toBe(false);
    expect(
      (
        await admin.call('POST', `/api/v1/notifications/deliveries/${row!.id}/result`, {
          result: 'inconnu',
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (await admin.call('POST', '/api/v1/notifications/deliveries/zzz/result', { result: 'inbox' }))
        .statusCode,
    ).toBe(404);
  });

  it('modèle inconnu ou non testable', async () => {
    await verified();
    expect((await run('zzz')).statusCode).toBe(404);
    expect((await run('test_address_verify')).statusCode).toBe(422);
  });

  it('historique : réel et test séparés, borné', async () => {
    await verified();
    await run('reminder_1');
    const real = makeContinuity(clock, courier);
    await real.continuity.arm({ ownerId: owner.id, correlationId: 'c' });
    clock.set(new Date((await real.continuity.status()).nextDueAt!));
    admin = await loginFull(app, owner, clock);
    await real.continuity.tick();
    await real.delivery.deliverDue();
    const get = async (q: string) =>
      (await admin.call('GET', `/api/v1/notifications/deliveries${q}`)).json()
        .deliveries as DeliveryView[];
    expect((await get('')).map((d) => d.template)).toEqual(['confirmation_request']);
    expect((await get('?scope=test')).every((d) => d.isTest)).toBe(true);
    expect(await get('?limit=1')).toHaveLength(1);
    expect(
      (await admin.call('GET', '/api/v1/notifications/deliveries?scope=autre')).statusCode,
    ).toBe(422);
  });
});

describe('diagnostic', () => {
  it('SPF et DMARC par DNS, DKIM non vérifiable, aucun secret SMTP exposé', async () => {
    const queried: string[] = [];
    await boot(
      {
        smtpUrl: 'smtp://utilisateur:secret-smtp@mail.exemple.test:2525',
        mailFrom: 'Le Relais <relais@exemple.test>',
      },
      async (name) => {
        queried.push(name);
        if (name.startsWith('_dmarc')) throw new Error('ENOTFOUND');
        return [['v=spf1 include:_spf.exemple.test ', '~all'], ['autre']];
      },
    );
    const res = await admin.call('GET', '/api/v1/notifications/diagnostics');
    const d = res.json() as Diagnostics;
    expect(d).toMatchObject({
      mailEnabled: true,
      smtp: { host: 'mail.exemple.test', port: '2525', secure: false },
      fromDomain: 'exemple.test',
      spf: { found: true, record: 'v=spf1 include:_spf.exemple.test ~all' },
      dmarc: { found: false, record: null },
    });
    expect(queried).toEqual(['exemple.test', '_dmarc.exemple.test']);
    expect(res.body).not.toMatch(/secret-smtp|utilisateur/);
    expect(d.notice).toContain('garantit la délivrabilité');
  });

  it('adresse d’expédition sans domaine, SMTP sécurisé, aucun enregistrement', async () => {
    await boot({ smtpUrl: 'smtps://mail.exemple.test', mailFrom: 'sans-domaine' }, async () => [
      ['rien'],
    ]);
    const d = (await admin.call('GET', '/api/v1/notifications/diagnostics')).json() as Diagnostics;
    expect(d).toMatchObject({ smtp: { secure: true }, fromDomain: null, spf: null, dmarc: null });
    await boot({ mailFrom: 'X <x@exemple.test>' }, async () => [['rien']]);
    const e = (await admin.call('GET', '/api/v1/notifications/diagnostics')).json() as Diagnostics;
    expect(e).toMatchObject({ smtp: null, spf: { found: false } });
  });

  it('sans transport e-mail : signalé', async () => {
    const real = makeContinuity(clock, disabledCourier);
    expect((await real.notifications.diagnostics()).mailEnabled).toBe(false);
  });
});
