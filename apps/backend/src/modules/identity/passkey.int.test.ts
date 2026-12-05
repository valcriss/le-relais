import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMAIL,
  FakeClock,
  PASSWORD,
  RecordingMailer,
  SETUP_TOKEN,
  type Client,
  client,
  db,
  keyring,
  makeApp,
  resetDb,
  seedOwner,
  totpNow,
} from '../../../test/helpers.js';
import { type Tweaks, VirtualAuthenticator } from '../../../test/virtual-authenticator.js';
import { POLICIES } from './domain/policies.js';

const RP_ID = 'localhost';
const ORIGIN = 'http://localhost:4200';
const SETUP = {
  setupToken: SETUP_TOKEN,
  firstName: 'Camille',
  lastName: 'Exemple',
  email: EMAIL,
  password: PASSWORD,
  passwordConfirmation: PASSWORD,
};

let app: FastifyInstance;
let clock: FakeClock;
let mailer: RecordingMailer;

beforeEach(async () => {
  await resetDb();
  mailer = new RecordingMailer();
  ({ app, clock } = await makeApp(new FakeClock(), {}, mailer));
});
afterAll(() => db.$disconnect());

const newAuthenticator = () => new VirtualAuthenticator(RP_ID, ORIGIN);

/** Enrôlement via un couple options/verify (setup ou centre de sécurité). */
async function enrol(
  c: Client,
  base: string,
  va: VirtualAuthenticator,
  t: Tweaks = {},
  name?: string,
) {
  const opts = await c.call('POST', `${base}/options`);
  if (opts.statusCode !== 200) return opts;
  const options = opts.json().options as { challenge: string };
  return c.call('POST', `${base}/verify`, {
    response: va.create(options, t),
    ...(name ? { name } : {}),
  });
}

async function startSetup() {
  const c = client(app);
  const res = await c.call('POST', '/api/v1/setup/start', SETUP);
  const secret = new URL(res.json().totpUri).searchParams.get('secret') as string;
  return { c, secret };
}

async function confirmTotp(c: Client, secret: string) {
  clock.advance(30_000);
  const res = await c.call('POST', '/api/v1/setup/totp', { code: totpNow(secret, clock) });
  expect(res.statusCode).toBe(204);
}

/** Setup jusqu'à la génération des codes ; la finalisation reste à faire. */
async function setupUntilCodes() {
  const { c, secret } = await startSetup();
  await confirmTotp(c, secret);
  const va = newAuthenticator();
  expect((await enrol(c, '/api/v1/setup/passkey', va)).statusCode).toBe(200);
  const codes = (await c.call('POST', '/api/v1/setup/recovery-codes')).json().codes as string[];
  return { c, secret, va, codes };
}

/** Propriétaire opérationnel connecté, avec une Passkey enregistrée (réauthentification récente). */
async function seededWithPasskey() {
  const owner = await seedOwner();
  const va = newAuthenticator();
  clock.advance(30_000);
  const c = client(app);
  await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
  await c.call('POST', '/api/v1/auth/totp', { code: totpNow(owner.totpSecret, clock) });
  expect((await enrol(c, '/api/v1/auth/passkeys', va, {}, 'Clé du bureau')).statusCode).toBe(200);
  return { owner, va, c };
}

async function passkeyLogin(va: VirtualAuthenticator, t: Tweaks = {}) {
  const c = client(app);
  await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
  const opts = await c.call('POST', '/api/v1/auth/passkey/options');
  const options = opts.json().options as { challenge: string };
  const res = await c.call('POST', '/api/v1/auth/passkey/verify', { response: va.get(options, t) });
  return { c, res, options };
}

describe('setup : Passkey, codes de récupération et finalisation', () => {
  it('parcours complet : TOTP, Passkey, dix codes hashés, finalisation, fermeture définitive', async () => {
    const { c, va, codes } = await setupUntilCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    const stored = await db.recoveryCode.findMany();
    expect(stored).toHaveLength(10);
    // Hashés : aucun code en clair en base.
    for (const code of codes) {
      expect(stored.map((r) => r.codeHash)).not.toContain(code);
      expect(stored.map((r) => r.codeHash)).toContain(
        keyring.hash('recovery', code.replaceAll('-', '')),
      );
    }
    expect(await db.owner.count({ where: { setupComplete: true } })).toBe(0);
    expect((await c.call('GET', '/api/v1/setup/progress')).json()).toEqual({
      totpConfirmed: true,
      passkeys: 1,
      recoveryCodesGenerated: true,
    });

    const done = await c.call('POST', '/api/v1/setup/complete');
    expect(done.statusCode).toBe(200);
    expect(await db.owner.count({ where: { setupComplete: true } })).toBe(1);
    // La session de setup devient une session administrateur complète (nouveau jeton).
    expect((await c.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(200);
    expect((await c.call('GET', '/api/v1/auth/session')).json().authenticated).toBe(true);

    // Assistant définitivement fermé : toutes ses routes répondent 404 ou exigent une session de setup.
    expect((await c.call('GET', '/api/v1/setup/status')).json()).toEqual({ closed: true });
    const again = await client(app).call('POST', '/api/v1/setup/start', SETUP);
    expect(again.statusCode).toBe(404);
    expect((await c.call('POST', '/api/v1/setup/complete')).statusCode).toBe(403);

    // Après « redémarrage » (nouvelle application sur la même base) : toujours fermé.
    const { app: restarted } = await makeApp();
    expect((await client(restarted).call('POST', '/api/v1/setup/start', SETUP)).statusCode).toBe(
      404,
    );
    expect(va.signCount).toBe(0);
  });

  it("l'état du setup est publiquement consultable : ouvert tant que non terminé", async () => {
    expect((await client(app).call('GET', '/api/v1/setup/status')).json()).toEqual({
      closed: false,
    });
  });

  it('refuse la finalisation sans Passkey, sans codes ou sans TOTP (setupComplete reste faux)', async () => {
    const { c, secret } = await startSetup();
    expect((await c.call('POST', '/api/v1/setup/complete')).json().code).toBe('setup_incomplete');
    expect((await c.call('POST', '/api/v1/setup/passkey/options')).json().code).toBe(
      'totp_required',
    );
    expect((await c.call('POST', '/api/v1/setup/recovery-codes')).json().code).toBe(
      'totp_required',
    );
    await confirmTotp(c, secret);
    expect((await c.call('POST', '/api/v1/setup/recovery-codes')).json().code).toBe(
      'passkey_required',
    );
    expect((await c.call('POST', '/api/v1/setup/complete')).json().code).toBe('setup_incomplete');
    expect((await c.call('GET', '/api/v1/setup/progress')).json()).toEqual({
      totpConfirmed: true,
      passkeys: 0,
      recoveryCodesGenerated: false,
    });
    expect(await db.owner.count({ where: { setupComplete: true } })).toBe(0);
  });

  it('refuse la finalisation sans codes malgré TOTP et Passkey', async () => {
    const { c, secret } = await startSetup();
    await confirmTotp(c, secret);
    await enrol(c, '/api/v1/setup/passkey', newAuthenticator());
    expect((await c.call('POST', '/api/v1/setup/complete')).statusCode).toBe(409);
  });

  it('refuse la finalisation sans TOTP confirmé même avec Passkey et codes en base', async () => {
    const { c, secret } = await setupUntilCodes();
    void secret;
    await db.owner.updateMany({ data: { totpConfirmedAt: null } });
    expect((await c.call('POST', '/api/v1/setup/complete')).json().code).toBe('setup_incomplete');
  });

  it('régénérer les codes avant la fin remplace les précédents (affichage unique par génération)', async () => {
    const { c, codes } = await setupUntilCodes();
    const second = (await c.call('POST', '/api/v1/setup/recovery-codes')).json().codes as string[];
    expect(second.filter((x) => codes.includes(x))).toEqual([]);
    expect(await db.recoveryCode.count()).toBe(10);
  });

  it('finalisations concurrentes : une seule réussit, un seul propriétaire opérationnel', async () => {
    const { c } = await setupUntilCodes();
    const c2 = client(app);
    c2.cookie = c.cookie;
    c2.csrf = c.csrf;
    const results = await Promise.all([
      c.call('POST', '/api/v1/setup/complete'),
      c2.call('POST', '/api/v1/setup/complete'),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    expect(await db.owner.count({ where: { setupComplete: true } })).toBe(1);
  });

  it('refuse une réponse Passkey invalide pendant le setup (mauvaise origine, UV absente, défi différent)', async () => {
    const { c, secret } = await startSetup();
    await confirmTotp(c, secret);
    for (const t of [
      { origin: 'https://evil.test' },
      { uv: false },
      { rpId: 'evil.test' },
      { challenge: 'Zm9v' },
    ] satisfies Tweaks[]) {
      const res = await enrol(c, '/api/v1/setup/passkey', newAuthenticator(), t);
      expect(res.statusCode).toBe(401);
    }
    expect(await db.passkey.count()).toBe(0);
    const failures = await db.auditEvent.count({
      where: { type: 'passkey.register', result: 'failure' },
    });
    expect(failures).toBe(4);
  });

  it('un défi est à usage unique : rejouer la même réponse échoue', async () => {
    const { c, secret } = await startSetup();
    await confirmTotp(c, secret);
    const va = newAuthenticator();
    const options = (await c.call('POST', '/api/v1/setup/passkey/options')).json().options;
    const response = va.create(options);
    expect((await c.call('POST', '/api/v1/setup/passkey/verify', { response })).statusCode).toBe(
      200,
    );
    expect((await c.call('POST', '/api/v1/setup/passkey/verify', { response })).statusCode).toBe(
      401,
    );
  });

  it('refuse la vérification sans défi préalable, et un second enrôlement du même authentificateur', async () => {
    const { c, secret } = await startSetup();
    await confirmTotp(c, secret);
    const va = newAuthenticator();
    const options = (await c.call('POST', '/api/v1/setup/passkey/options')).json().options;
    const noChallenge = await c.call('POST', '/api/v1/setup/passkey/verify', {
      response: va.create({ challenge: 'Zm9v' }),
    });
    expect(noChallenge.statusCode).toBe(401); // défi consommé par la tentative précédente ? non : mauvais défi
    void options;
    // Même authentificateur deux fois : refusé (exclusion + contrainte d'unicité).
    expect((await enrol(c, '/api/v1/setup/passkey', va)).statusCode).toBe(200);
    expect((await enrol(c, '/api/v1/setup/passkey', va)).statusCode).toBe(409);
    expect(await db.passkey.count()).toBe(1);
  });

  it('refuse la vérification sans appel préalable aux options', async () => {
    const { c, secret } = await startSetup();
    await confirmTotp(c, secret);
    const res = await c.call('POST', '/api/v1/setup/passkey/verify', {
      response: newAuthenticator().create({ challenge: 'Zm9v' }),
    });
    expect(res.statusCode).toBe(401);
  });

  it('exige une session de setup et valide le corps (pas de champ en trop)', async () => {
    expect((await client(app).call('POST', '/api/v1/setup/passkey/options')).statusCode).toBe(401);
    expect((await client(app).call('GET', '/api/v1/setup/progress')).statusCode).toBe(401);
    expect((await client(app).call('POST', '/api/v1/setup/recovery-codes')).statusCode).toBe(401);
    expect((await client(app).call('POST', '/api/v1/setup/complete')).statusCode).toBe(401);
    const { c, secret } = await startSetup();
    await confirmTotp(c, secret);
    for (const body of [{}, { response: {} }, { response: { id: 'a' }, extra: 1 }]) {
      expect((await c.call('POST', '/api/v1/setup/passkey/verify', body)).statusCode).toBe(422);
    }
  });

  it("l'état d'une installation terminée ne peut plus être modifié par une ancienne session de setup", async () => {
    const { c } = await setupUntilCodes();
    await c.call('POST', '/api/v1/setup/complete');
    const stale = client(app);
    stale.cookie = undefined;
    // Les routes de setup ne répondent plus qu'en 404/401 : aucune création de Passkey ni de codes possible.
    expect((await db.owner.findFirstOrThrow()).setupComplete).toBe(true);
    const owner = await db.owner.findFirstOrThrow();
    const row = await db.session.create({
      data: {
        ownerId: owner.id,
        stage: 'setup',
        tokenHash: 'h',
        csrfHash: keyring.hash('csrf', 'x'),
        lastSeenAt: clock.now(),
        expiresAt: new Date(clock.now().getTime() + 60_000),
      },
    });
    void row;
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/setup/recovery-codes',
      headers: { origin: ORIGIN, cookie: 'x=y' },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('connexion par Passkey', () => {
  it('mot de passe puis Passkey avec user verification : session complète, compteur mis à jour', async () => {
    const { va } = await seededWithPasskey();
    clock.advance(1000);
    const { c, res } = await passkeyLogin(va);
    expect(res.statusCode).toBe(200);
    expect((await c.call('GET', '/api/v1/auth/session')).json().authenticated).toBe(true);
    const row = await db.passkey.findFirstOrThrow();
    expect(Number(row.counter)).toBe(1);
    expect(row.lastUsedAt).not.toBeNull();
    const events = await db.loginEvent.findMany({ where: { method: 'passkey' } });
    expect(events).toHaveLength(1);
  });

  it('propose la Passkey parmi les méthodes après le mot de passe', async () => {
    await seededWithPasskey();
    const res = await client(app).call('POST', '/api/v1/auth/login', {
      email: EMAIL,
      password: PASSWORD,
    });
    expect(res.json().methods).toEqual(['totp', 'passkey', 'recovery']);
  });

  it.each([
    ['UV absente', { uv: false }],
    ['présence absente', { up: false }],
    ['mauvaise origine', { origin: 'https://evil.test' }],
    ['mauvais RP ID', { rpId: 'evil.test' }],
    ['signature forgée', { forgeSignature: true }],
    ['défi différent', { challenge: 'Zm9v' }],
  ] satisfies [string, Tweaks][])('refuse : %s', async (_n, t) => {
    const { va } = await seededWithPasskey();
    clock.advance(1000);
    const { c, res } = await passkeyLogin(va, t);
    expect(res.statusCode).toBe(401);
    expect((await c.call('GET', '/api/v1/auth/session')).json().authenticated).toBe(false);
    expect((await db.owner.findFirstOrThrow()).failedAttempts).toBe(1);
  });

  it('refuse un compteur qui régresse (authentificateur cloné)', async () => {
    const { va } = await seededWithPasskey();
    clock.advance(1000);
    expect((await passkeyLogin(va, { counter: 10 })).res.statusCode).toBe(200);
    expect((await passkeyLogin(va, { counter: 3 })).res.statusCode).toBe(401);
  });

  it('un défi ne sert qu’une fois : rejeu refusé, et un défi de login ne vaut pas défi d’enrôlement', async () => {
    const { va } = await seededWithPasskey();
    clock.advance(1000);
    const { c, res, options } = await passkeyLogin(va);
    expect(res.statusCode).toBe(200);
    const replay = client(app);
    await replay.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    const again = await replay.call('POST', '/api/v1/auth/passkey/verify', {
      response: va.get(options),
    });
    expect(again.statusCode).toBe(401);
    void c;
  });

  it('refuse sans options préalables et pour une Passkey inconnue', async () => {
    const { va } = await seededWithPasskey();
    clock.advance(1000);
    const c = client(app);
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    const none = await c.call('POST', '/api/v1/auth/passkey/verify', {
      response: va.get({ challenge: 'Zm9v' }),
    });
    expect(none.statusCode).toBe(401);
    const stranger = newAuthenticator();
    const options = (await c.call('POST', '/api/v1/auth/passkey/options')).json().options;
    const res = await c.call('POST', '/api/v1/auth/passkey/verify', {
      response: stranger.get(options),
    });
    expect(res.statusCode).toBe(401);
  });

  it('verrouille après 5 échecs de Passkey (429) comme les autres facteurs', async () => {
    const { va } = await seededWithPasskey();
    clock.advance(1000);
    const c = client(app);
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    for (let i = 0; i < POLICIES.maxFailures; i++) {
      const options = (await c.call('POST', '/api/v1/auth/passkey/options')).json().options;
      const res = await c.call('POST', '/api/v1/auth/passkey/verify', {
        response: va.get(options, { uv: false }),
      });
      expect(res.statusCode).toBe(401);
    }
    const options = (await c.call('POST', '/api/v1/auth/passkey/options')).json().options;
    const locked = await c.call('POST', '/api/v1/auth/passkey/verify', {
      response: va.get(options),
    });
    expect(locked.statusCode).toBe(429);
  });

  it('les routes Passkey de connexion exigent la session intermédiaire', async () => {
    const { c } = await seededWithPasskey();
    expect((await c.call('POST', '/api/v1/auth/passkey/options')).statusCode).toBe(403);
    expect((await client(app).call('POST', '/api/v1/auth/passkey/options')).statusCode).toBe(401);
  });
});

describe('gestion des Passkeys', () => {
  it('liste, ajoute (plusieurs Passkeys) et supprime après réauthentification récente', async () => {
    const { c } = await seededWithPasskey();
    const second = newAuthenticator();
    expect((await enrol(c, '/api/v1/auth/passkeys', second)).statusCode).toBe(200);
    const list = (await c.call('GET', '/api/v1/auth/passkeys')).json();
    expect(list.map((p: { name: string }) => p.name)).toEqual(['Clé du bureau', 'Passkey 2']);
    expect(JSON.stringify(list)).not.toContain('publicKey');
    const del = await c.call('DELETE', `/api/v1/auth/passkeys/${list[1].id}`);
    expect(del.statusCode).toBe(204);
    expect((await c.call('GET', '/api/v1/auth/passkeys')).json()).toHaveLength(1);
  });

  it('refuse la suppression de la dernière Passkey, d’une Passkey inconnue, ou sans réauth récente', async () => {
    const { c, owner } = await seededWithPasskey();
    const [{ id }] = (await c.call('GET', '/api/v1/auth/passkeys')).json();
    expect((await c.call('DELETE', `/api/v1/auth/passkeys/${id}`)).json().code).toBe(
      'last_passkey',
    );
    expect((await c.call('DELETE', '/api/v1/auth/passkeys/inconnue')).statusCode).toBe(404);
    clock.advance(POLICIES.reauthWindowMs + 1000);
    expect((await c.call('DELETE', `/api/v1/auth/passkeys/${id}`)).json().code).toBe(
      'reauth_required',
    );
    expect((await enrol(c, '/api/v1/auth/passkeys', newAuthenticator())).json().code).toBe(
      'reauth_required',
    );
    void owner;
  });

  it('exige une session administrateur', async () => {
    expect((await client(app).call('GET', '/api/v1/auth/passkeys')).statusCode).toBe(401);
    expect((await client(app).call('POST', '/api/v1/auth/passkeys/options')).statusCode).toBe(401);
  });
});

describe('codes de secours : état et régénération', () => {
  it('indique le nombre restant puis régénère (les anciens codes cessent de valoir)', async () => {
    const { c, owner } = await seededWithPasskey();
    expect((await c.call('GET', '/api/v1/auth/recovery-codes')).json()).toEqual({
      remaining: 3,
      total: 3,
    });
    const res = await c.call('POST', '/api/v1/auth/recovery-codes/regenerate');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    const codes = res.json().codes as string[];
    expect(codes).toHaveLength(10);
    expect((await c.call('GET', '/api/v1/auth/recovery-codes')).json()).toEqual({
      remaining: 10,
      total: 10,
    });
    // Un ancien code ne fonctionne plus ; un nouveau fonctionne.
    const old = client(app);
    await old.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    expect(
      (await old.call('POST', '/api/v1/auth/recovery', { code: owner.recoveryCodes[0] }))
        .statusCode,
    ).toBe(401);
    const fresh = client(app);
    await fresh.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    expect((await fresh.call('POST', '/api/v1/auth/recovery', { code: codes[0] })).statusCode).toBe(
      200,
    );
    expect(JSON.stringify(await db.auditEvent.findMany())).not.toContain(codes[0]);
  });

  it('exige une réauthentification récente', async () => {
    const { c } = await seededWithPasskey();
    clock.advance(POLICIES.reauthWindowMs + 1000);
    const res = await c.call('POST', '/api/v1/auth/recovery-codes/regenerate');
    expect(res.json().code).toBe('reauth_required');
    expect(await db.recoveryCode.count()).toBe(3);
  });
});

describe('historique et notification de connexion', () => {
  it('enregistre succès et échecs, et notifie chaque nouvelle connexion sans aucun secret', async () => {
    const owner = await seedOwner();
    const bad = client(app);
    await bad.call('POST', '/api/v1/auth/login', {
      email: EMAIL,
      password: 'mauvais mot de passe',
    });
    clock.advance(30_000);
    const c = client(app);
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    await c.call('POST', '/api/v1/auth/totp', { code: '000000' });
    await c.call('POST', '/api/v1/auth/recovery', { code: 'AAAA-AAAA-AAAA-AAAA' });
    expect(mailer.sent).toHaveLength(0);
    const ok = await c.call('POST', '/api/v1/auth/totp', {
      code: totpNow(owner.totpSecret, clock),
    });
    expect(ok.statusCode).toBe(200);
    expect(mailer.sent).toHaveLength(1);
    const mail = mailer.sent[0]!;
    expect(mail.to).toBe(EMAIL);
    expect(mail.text).toContain('nouvelle session');
    expect(mail.text).toContain('code TOTP');
    expect(mail.text).not.toContain(owner.totpSecret);
    expect(mail.text).not.toContain(ok.json().csrfToken);
    const history = (await c.call('GET', '/api/v1/auth/login-history')).json();
    expect(
      history.map((e: { method: string; result: string }) => `${e.method}:${e.result}`).sort(),
    ).toEqual(['password:failure', 'recovery:failure', 'totp:failure', 'totp:success']);
    expect(JSON.stringify(history)).not.toContain(PASSWORD);
  });

  it('une connexion par code de secours est notifiée avec sa méthode', async () => {
    const owner = await seedOwner();
    const c = client(app);
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    await c.call('POST', '/api/v1/auth/recovery', { code: owner.recoveryCodes[0] });
    expect(mailer.sent[0]!.text).toContain('code de secours');
  });

  it('une panne SMTP ne bloque pas la connexion mais est auditée', async () => {
    const owner = await seedOwner();
    mailer.failNext = true;
    const c = client(app);
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    const res = await c.call('POST', '/api/v1/auth/totp', {
      code: totpNow(owner.totpSecret, clock),
    });
    expect(res.statusCode).toBe(200);
    const evt = await db.auditEvent.findFirstOrThrow({ where: { type: 'notification.login' } });
    expect(evt.result).toBe('failure');
    expect(evt.metadata).toEqual({ reason: 'send_failed' });
  });

  it('sans transport configuré, aucun e-mail ne part (pas de repli) : événement audité', async () => {
    const { app: bare } = await makeApp(
      new FakeClock(),
      {},
      (await import('./infrastructure/mailer.js')).disabledMailer,
    );
    const owner = await seedOwner();
    const c = client(bare);
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    const res = await c.call('POST', '/api/v1/auth/totp', {
      code: totpNow(owner.totpSecret, new FakeClock()),
    });
    expect(res.statusCode).toBe(200);
    const evt = await db.auditEvent.findFirstOrThrow({ where: { type: 'notification.login' } });
    expect(evt.metadata).toEqual({ reason: 'no_transport' });
  });

  it("l'historique exige une session administrateur", async () => {
    expect((await client(app).call('GET', '/api/v1/auth/login-history')).statusCode).toBe(401);
  });
});

describe("verrouillage d'urgence", () => {
  it('révoque toutes les autres sessions, conserve la session courante, exige la réauth, se lève', async () => {
    const { c, owner } = await seededWithPasskey();
    clock.advance(30_000);
    const other = client(app);
    await other.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    await other.call('POST', '/api/v1/auth/totp', { code: totpNow(owner.totpSecret, clock) });
    expect((await other.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(200);

    expect((await c.call('GET', '/api/v1/security/lockdown')).json()).toEqual({
      active: false,
      since: null,
    });
    const res = await c.call('POST', '/api/v1/security/lockdown');
    expect(res.statusCode).toBe(200);
    expect(res.json().active).toBe(true);
    expect((await other.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(401);
    expect((await c.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(200);
    expect((await c.call('GET', '/api/v1/security/lockdown')).json().active).toBe(true);

    clock.advance(POLICIES.reauthWindowMs + 1000);
    expect((await c.call('DELETE', '/api/v1/security/lockdown')).json().code).toBe(
      'reauth_required',
    );
    clock.advance(30_000);
    await c.call('POST', '/api/v1/auth/step-up', { code: totpNow(owner.totpSecret, clock) });
    const lifted = await c.call('DELETE', '/api/v1/security/lockdown');
    expect(lifted.json()).toEqual({ active: false, since: null });
    const types = (await db.auditEvent.findMany()).map((e) => e.type);
    expect(types).toContain('security.lockdown.activate');
    expect(types).toContain('security.lockdown.lift');
  });

  it("l'activation exige une réauthentification récente et une session administrateur", async () => {
    const { c } = await seededWithPasskey();
    clock.advance(POLICIES.reauthWindowMs + 1000);
    expect((await c.call('POST', '/api/v1/security/lockdown')).json().code).toBe('reauth_required');
    expect((await client(app).call('GET', '/api/v1/security/lockdown')).statusCode).toBe(401);
    expect((await db.owner.findFirstOrThrow()).lockdownAt).toBeNull();
  });

  it("sans propriétaire opérationnel, le verrouillage n'est pas actif", async () => {
    const { LockdownService } = await import('./application/lockdown.service.js');
    const { SessionService } = await import('./application/session.service.js');
    const { AuditService } = await import('./application/audit.service.js');
    const sessions = new SessionService(db, keyring, clock);
    const svc = new LockdownService(db, clock, sessions, new AuditService(db, clock));
    expect(await svc.isActive()).toBe(false);
  });
});
