import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMAIL,
  FakeClock,
  ORIGIN,
  PASSWORD,
  SETUP_TOKEN,
  type SeededOwner,
  client,
  db,
  loginFull,
  makeApp,
  resetDb,
  seedOwner,
  totpNow,
} from '../../../test/helpers.js';
import { totpCodeAt } from './infrastructure/totp.js';
import { TOTP_CONTEXT } from './application/auth.service.js';
import { keyring } from '../../../test/helpers.js';

let app: FastifyInstance;
let clock: FakeClock;

beforeEach(async () => {
  await resetDb();
  ({ app, clock } = await makeApp());
});
afterAll(async () => {
  await db.$disconnect();
});

const SETUP = {
  setupToken: SETUP_TOKEN,
  firstName: 'Camille',
  lastName: 'Exemple',
  email: EMAIL,
  password: PASSWORD,
  passwordConfirmation: PASSWORD,
};

async function auditTypes(): Promise<string[]> {
  return (await db.auditEvent.findMany({ orderBy: { at: 'asc' } })).map(
    (e) => `${e.type}:${e.result}`,
  );
}

describe('assistant d’installation', () => {
  it('refuse un jeton de setup invalide', async () => {
    const res = await client(app).call('POST', '/api/v1/setup/start', {
      ...SETUP,
      setupToken: 'faux',
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('setup_token_invalid');
    expect(await db.owner.count()).toBe(0);
  });

  it.each([
    ['confirmation différente', { passwordConfirmation: 'autre mot de passe long' }],
    ['mot de passe trop court', { password: 'court', passwordConfirmation: 'court' }],
    ['email invalide', { email: 'pas-un-email' }],
    ['champ en trop', { admin: true }],
  ])('refuse : %s (422)', async (_n, patch) => {
    const res = await client(app).call('POST', '/api/v1/setup/start', { ...SETUP, ...patch });
    expect(res.statusCode).toBe(422);
    expect(await db.owner.count()).toBe(0);
  });

  it('crée un propriétaire non opérationnel avec un secret TOTP chiffré, sans fuite de secret', async () => {
    const c = client(app);
    const res = await c.call('POST', '/api/v1/setup/start', SETUP);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totpUri).toMatch(/^otpauth:\/\/totp\//);
    expect(body.totpQrSvg).toContain('<svg');
    const owner = await db.owner.findFirstOrThrow();
    expect(owner.setupComplete).toBe(false);
    expect(owner.passwordHash).not.toContain(PASSWORD);
    const secret = new URL(body.totpUri).searchParams.get('secret') ?? '';
    expect(owner.totpSecretEnc).not.toContain(secret);
    expect(keyring.open(owner.totpSecretEnc ?? '', TOTP_CONTEXT)).toBe(secret);
    expect(res.headers['set-cookie']).toContain('HttpOnly');
    expect(res.headers['set-cookie']).toContain('Secure');
    expect(res.headers['set-cookie']).toContain('SameSite=Strict');
  });

  it('valide le TOTP, refuse un code faux puis le rejeu du même code', async () => {
    const c = client(app);
    const start = (await c.call('POST', '/api/v1/setup/start', SETUP)).json();
    const secret = new URL(start.totpUri).searchParams.get('secret') ?? '';
    const bad = await c.call('POST', '/api/v1/setup/totp', { code: '000000' });
    expect(bad.statusCode).toBe(401);
    const good = await c.call('POST', '/api/v1/setup/totp', { code: totpNow(secret, clock) });
    expect(good.statusCode).toBe(204);
    expect((await db.owner.findFirstOrThrow()).totpConfirmedAt).not.toBeNull();
    const again = await c.call('POST', '/api/v1/setup/totp', { code: totpNow(secret, clock) });
    expect(again.statusCode).toBe(409);
  });

  it('refuse la validation TOTP sans session de setup', async () => {
    const res = await client(app).call('POST', '/api/v1/setup/totp', { code: '123456' });
    expect(res.statusCode).toBe(401);
  });

  it('garantit un seul propriétaire malgré des démarrages concurrents', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, () => client(app).call('POST', '/api/v1/setup/start', SETUP)),
    );
    expect(
      results.every((r) => r.statusCode === 200 || r.statusCode === 409 || r.statusCode === 500),
    ).toBe(true);
    expect(await db.owner.count()).toBe(1);
  });

  it('reste réutilisable tant que non terminé : un setup abandonné est remplacé', async () => {
    await client(app).call('POST', '/api/v1/setup/start', SETUP);
    const second = await client(app).call('POST', '/api/v1/setup/start', {
      ...SETUP,
      firstName: 'Autre',
    });
    expect(second.statusCode).toBe(200);
    expect(await db.owner.count()).toBe(1);
    expect((await db.owner.findFirstOrThrow()).firstName).toBe('Autre');
  });

  it('est définitivement fermé une fois le setup terminé (404), même avec le bon jeton', async () => {
    await seedOwner();
    const res = await client(app).call('POST', '/api/v1/setup/start', SETUP);
    expect(res.statusCode).toBe(404);
    expect(await db.owner.count()).toBe(1);
  });

  it('une session de setup ne donne accès à aucune route administrateur', async () => {
    const c = client(app);
    await c.call('POST', '/api/v1/setup/start', SETUP);
    expect((await c.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(403);
  });
});

describe('connexion', () => {
  let owner: SeededOwner;
  beforeEach(async () => {
    owner = await seedOwner();
  });

  it('réponse identique pour une adresse inconnue et un mauvais mot de passe', async () => {
    const a = await client(app).call('POST', '/api/v1/auth/login', {
      email: 'inconnu@exemple.test',
      password: PASSWORD,
    });
    const b = await client(app).call('POST', '/api/v1/auth/login', {
      email: EMAIL,
      password: 'mauvais mot de passe',
    });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect({ ...a.json(), correlationId: '' }).toEqual({ ...b.json(), correlationId: '' });
  });

  it("ne connecte pas un compte dont le setup n'est pas terminé", async () => {
    await db.owner.updateMany({ data: { setupComplete: false } });
    const res = await client(app).call('POST', '/api/v1/auth/login', {
      email: EMAIL,
      password: PASSWORD,
    });
    expect(res.statusCode).toBe(401);
  });

  it('mot de passe seul : session intermédiaire sans accès administrateur', async () => {
    const c = client(app);
    const res = await c.call('POST', '/api/v1/auth/login', {
      email: EMAIL.toUpperCase(),
      password: PASSWORD,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ mfaRequired: true });
    expect((await c.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(403);
    const info = (await c.call('GET', '/api/v1/auth/session')).json();
    expect(info).toEqual({
      authenticated: false,
      stage: 'mfa_pending',
      csrfToken: c.csrf,
    });
  });

  it('TOTP valide : session complète, jeton renouvelé (anti-fixation)', async () => {
    const c = client(app);
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    const pendingCookie = c.cookie;
    clock.advance(30_000);
    const res = await c.call('POST', '/api/v1/auth/totp', {
      code: totpNow(owner.totpSecret, clock),
    });
    expect(res.statusCode).toBe(200);
    expect(c.cookie).not.toBe(pendingCookie);
    expect((await c.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(200);
    // L'ancien jeton (intermédiaire) est inutilisable.
    const old = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: { cookie: pendingCookie ?? '' },
    });
    expect(old.json()).toEqual({ authenticated: false });
  });

  it('ignore un cookie de session injecté avant la connexion (fixation)', async () => {
    const c = client(app);
    c.cookie = '__Host-relais_session=jeton-impose-par-un-attaquant';
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    expect(c.cookie).not.toContain('jeton-impose');
  });

  it('refuse un code TOTP faux et le rejeu d’un code déjà consommé', async () => {
    const a = await loginFull(app, owner, clock);
    expect(a.cookie).toBeDefined();
    const code = totpNow(owner.totpSecret, clock);
    const b = client(app);
    await b.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    const replay = await b.call('POST', '/api/v1/auth/totp', { code });
    expect(replay.statusCode).toBe(401);
    expect((await b.call('POST', '/api/v1/auth/totp', { code: '000000' })).statusCode).toBe(401);
    const types = await auditTypes();
    expect(types).toContain('auth.totp:failure');
  });

  it('refuse le rejeu simultané d’un même code (une seule session obtenue)', async () => {
    clock.advance(30_000);
    const code = totpNow(owner.totpSecret, clock);
    const clients = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const c = client(app);
        await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
        return c;
      }),
    );
    const results = await Promise.all(
      clients.map((c) => c.call('POST', '/api/v1/auth/totp', { code })),
    );
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
  });

  it('verrouille après 5 échecs (429), même avec les bons identifiants, puis lève le verrou', async () => {
    for (let i = 0; i < 5; i++) {
      await client(app).call('POST', '/api/v1/auth/login', { email: EMAIL, password: `faux-${i}` });
    }
    const locked = await client(app).call('POST', '/api/v1/auth/login', {
      email: EMAIL,
      password: PASSWORD,
    });
    expect(locked.statusCode).toBe(429);
    clock.advance(16 * 60_000);
    const ok = await client(app).call('POST', '/api/v1/auth/login', {
      email: EMAIL,
      password: PASSWORD,
    });
    expect(ok.statusCode).toBe(200);
  });

  it('verrouille aussi les échecs répétés du second facteur et du code de secours', async () => {
    const c = client(app);
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    for (let i = 0; i < 3; i++) await c.call('POST', '/api/v1/auth/totp', { code: '000000' });
    for (let i = 0; i < 2; i++)
      await c.call('POST', '/api/v1/auth/recovery', { code: 'AAAA-AAAA-AAAA-AAAA' });
    expect(
      (await c.call('POST', '/api/v1/auth/totp', { code: totpNow(owner.totpSecret, clock) }))
        .statusCode,
    ).toBe(429);
    expect(
      (await c.call('POST', '/api/v1/auth/recovery', { code: owner.recoveryCodes[0] ?? '' }))
        .statusCode,
    ).toBe(429);
  });

  it('un code de secours est à usage unique, insensible à la casse et aux tirets', async () => {
    const code = owner.recoveryCodes[0] ?? '';
    const c = client(app);
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    const res = await c.call('POST', '/api/v1/auth/recovery', {
      code: code.toLowerCase().replaceAll('-', ' '),
    });
    expect(res.statusCode).toBe(200);
    const d = client(app);
    await d.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    expect((await d.call('POST', '/api/v1/auth/recovery', { code })).statusCode).toBe(401);
    expect(await db.recoveryCode.count({ where: { usedAt: { not: null } } })).toBe(1);
  });

  it('un code de secours ne peut pas être consommé deux fois en parallèle', async () => {
    const code = owner.recoveryCodes[1] ?? '';
    const clients = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const c = client(app);
        await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
        return c;
      }),
    );
    const results = await Promise.all(
      clients.map((c) => c.call('POST', '/api/v1/auth/recovery', { code })),
    );
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
  });

  it('la déconnexion révoque la session côté serveur', async () => {
    const c = await loginFull(app, owner, clock);
    const cookie = c.cookie ?? '';
    expect((await c.call('POST', '/api/v1/auth/logout')).statusCode).toBe(204);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/sessions',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(401);
  });

  it('se déconnecter sans session est refusé', async () => {
    expect((await client(app).call('POST', '/api/v1/auth/logout')).statusCode).toBe(401);
  });
});

describe('sessions', () => {
  let owner: SeededOwner;
  beforeEach(async () => {
    owner = await seedOwner();
  });

  it('expire après inactivité', async () => {
    const c = await loginFull(app, owner, clock);
    clock.advance(31 * 60_000);
    expect((await c.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(401);
  });

  it('prolonge la session active, mais expire à la durée absolue', async () => {
    const c = await loginFull(app, owner, clock);
    for (let i = 0; i < 24; i++) {
      clock.advance(29 * 60_000);
      expect((await c.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(200);
    }
    clock.advance(29 * 60_000);
    expect((await c.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(401);
  });

  it('la session intermédiaire expire en 5 minutes', async () => {
    const c = client(app);
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    clock.advance(6 * 60_000);
    expect(
      (await c.call('POST', '/api/v1/auth/totp', { code: totpNow(owner.totpSecret, clock) }))
        .statusCode,
    ).toBe(401);
  });

  it('liste les sessions et permet de révoquer une autre session', async () => {
    const a = await loginFull(app, owner, clock);
    const b = await loginFull(app, owner, clock);
    const list = (await a.call('GET', '/api/v1/auth/sessions')).json();
    expect(list).toHaveLength(2);
    const other = list.find((s: { current: boolean }) => !s.current);
    expect((await a.call('DELETE', `/api/v1/auth/sessions/${other.id}`)).statusCode).toBe(204);
    expect((await b.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(401);
    expect((await a.call('DELETE', `/api/v1/auth/sessions/${other.id}`)).statusCode).toBe(404);
    expect((await a.call('DELETE', '/api/v1/auth/sessions/inconnue')).statusCode).toBe(404);
  });

  it('révoque toutes les autres sessions après réauthentification récente', async () => {
    const a = await loginFull(app, owner, clock);
    const b = await loginFull(app, owner, clock);
    const res = await b.call('POST', '/api/v1/auth/sessions/revoke-all');
    expect(res.json()).toEqual({ revoked: 1 });
    expect((await a.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(401);
    expect((await b.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(200);
  });

  it('exige une réauthentification récente pour une action sensible, puis l’accepte après step-up', async () => {
    const c = await loginFull(app, owner, clock);
    clock.advance(11 * 60_000);
    const denied = await c.call('POST', '/api/v1/auth/sessions/revoke-all');
    expect(denied.statusCode).toBe(403);
    expect(denied.json().code).toBe('reauth_required');
    clock.advance(30_000);
    expect(
      (await c.call('POST', '/api/v1/auth/step-up', { code: totpNow(owner.totpSecret, clock) }))
        .statusCode,
    ).toBe(204);
    expect((await c.call('POST', '/api/v1/auth/sessions/revoke-all')).statusCode).toBe(200);
  });

  it('refuse un step-up avec un mauvais code', async () => {
    const c = await loginFull(app, owner, clock);
    expect((await c.call('POST', '/api/v1/auth/step-up', { code: '000000' })).statusCode).toBe(401);
  });
});

describe('cookie de session', () => {
  it('GET /auth/session sans cookie : non authentifié, sans mise en cache', async () => {
    const res = await client(app).call('GET', '/api/v1/auth/session');
    expect(res.json()).toEqual({ authenticated: false });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('en développement HTTP (cookieSecure=false) : cookie sans préfixe __Host- ni Secure', async () => {
    await seedOwner();
    const { app: plain } = await makeApp(clock, { cookieSecure: false });
    const res = await plain.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: ORIGIN },
      payload: { email: EMAIL, password: PASSWORD },
    });
    const set = String(res.headers['set-cookie']);
    expect(set).toMatch(/^relais_session=/);
    expect(set).not.toContain('Secure');
    expect(set).toContain('HttpOnly');
  });
});

describe('CSRF et origine', () => {
  let owner: SeededOwner;
  beforeEach(async () => {
    owner = await seedOwner();
  });

  it('refuse une mutation sans jeton CSRF ou avec un jeton faux', async () => {
    const c = await loginFull(app, owner, clock);
    const noToken = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie: c.cookie ?? '', origin: ORIGIN },
    });
    expect(noToken.statusCode).toBe(403);
    expect(noToken.json().code).toBe('csrf_invalid');
    const wrong = await c.call('POST', '/api/v1/auth/logout', undefined, {
      'x-csrf-token': 'faux',
    });
    expect(wrong.statusCode).toBe(403);
    expect((await c.call('GET', '/api/v1/auth/sessions')).statusCode).toBe(200);
  });

  it('refuse une origine étrangère, y compris pour le login', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'https://evil.example' },
      payload: { email: EMAIL, password: PASSWORD },
    });
    expect(login.statusCode).toBe(403);
    expect(login.json().code).toBe('origin_refused');
    const c = await loginFull(app, owner, clock);
    const res = await c.call('POST', '/api/v1/auth/logout', undefined, {
      origin: 'https://evil.example',
    });
    expect(res.statusCode).toBe(403);
  });

  it('accepte une requête sans en-tête Origin (client non navigateur) avec CSRF valide', async () => {
    const c = await loginFull(app, owner, clock);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie: c.cookie ?? '', 'x-csrf-token': c.csrf ?? '' },
    });
    expect(res.statusCode).toBe(204);
  });

  it('le jeton CSRF d’une session ne fonctionne pas sur une autre', async () => {
    const a = await loginFull(app, owner, clock);
    const b = await loginFull(app, owner, clock);
    const res = await a.call('POST', '/api/v1/auth/logout', undefined, {
      'x-csrf-token': b.csrf ?? '',
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('limitation de débit et audit', () => {
  it('limite les tentatives de connexion par IP (429)', async () => {
    await seedOwner();
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      codes.push(
        (
          await client(app).call('POST', '/api/v1/auth/login', {
            email: 'x@exemple.test',
            password: 'x',
          })
        ).statusCode,
      );
    }
    expect(codes).toContain(429);
    const limited = await client(app).call('POST', '/api/v1/auth/login', {
      email: 'x@exemple.test',
      password: 'x',
    });
    expect(limited.json()).toMatchObject({
      code: 'too_many_attempts',
      correlationId: expect.any(String),
    });
  });

  it('journalise les événements sensibles sans aucun secret', async () => {
    const owner = await seedOwner();
    await client(app).call('POST', '/api/v1/auth/login', {
      email: EMAIL,
      password: 'mauvais-mot-de-passe',
    });
    const c = await loginFull(app, owner, clock);
    await c.call('POST', '/api/v1/auth/logout');
    const types = await auditTypes();
    expect(types).toEqual(
      expect.arrayContaining([
        'auth.login:failure',
        'auth.login.password:success',
        'auth.login:success',
        'auth.logout:success',
      ]),
    );
    const dump = JSON.stringify(await db.auditEvent.findMany());
    for (const secret of [
      PASSWORD,
      'mauvais-mot-de-passe',
      owner.totpSecret,
      owner.recoveryCodes[0] ?? '',
      c.csrf ?? '',
      totpCodeAt(owner.totpSecret, clock.now()),
    ]) {
      expect(dump).not.toContain(secret);
    }
    const events = await db.auditEvent.findMany();
    expect(events.every((e) => e.correlationId.length >= 8)).toBe(true);
  });

  it('le journal d’audit est en ajout seul (modification et suppression refusées par la base)', async () => {
    await client(app).call('POST', '/api/v1/auth/login', {
      email: 'x@exemple.test',
      password: 'x',
    });
    const e = await db.auditEvent.findFirstOrThrow();
    await expect(
      db.auditEvent.update({ where: { id: e.id }, data: { result: 'success' } }),
    ).rejects.toThrow();
    await expect(db.auditEvent.delete({ where: { id: e.id } })).rejects.toThrow();
    expect(await db.auditEvent.count()).toBe(1);
  });
});
