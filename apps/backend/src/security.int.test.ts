import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EMAIL,
  PASSWORD,
  loginFull,
  totpNow,
  RecordingMailer,
  makeApp,
  resetDb,
  seedOwner,
  client,
} from '../test/helpers.js';

/**
 * Qualification (lot 9) : refus par défaut. Toute route qui n'a AUCUN garde (session, jeton, origine) doit être
 * listée ici avec la raison pour laquelle elle est publique ; une nouvelle route non gardée fait échouer ce test.
 */
const PUBLIC: Record<string, string> = {
  'GET /health': 'sonde minimale',
  'GET /health/live': 'sonde minimale',
  'GET /health/ready': 'sonde minimale',
  'GET /metrics': 'jeton dédié vérifié dans le gestionnaire (404 sinon)',
  'GET /api/v1/auth/session': 'état de session : anonyme = { authenticated: false } uniquement',
  'GET /api/v1/setup/status': 'état public de l’assistant (booléen)',
  'GET /api/v1/setup/progress': 'jeton d’installation vérifié dans le gestionnaire',
  'POST /api/v1/setup/start': 'jeton d’installation',
  'POST /api/v1/setup/totp': 'session d’installation',
  'POST /api/v1/setup/passkey/options': 'session d’installation',
  'POST /api/v1/setup/passkey/verify': 'session d’installation',
  'POST /api/v1/setup/recovery-codes': 'session d’installation',
  'POST /api/v1/setup/complete': 'session d’installation',
  'POST /api/v1/auth/login': 'authentification (limitée en débit)',
  'POST /api/v1/auth/totp': 'seconde étape, session partielle',
  'POST /api/v1/auth/recovery': 'seconde étape, session partielle',
  'POST /api/v1/auth/passkey/options': 'authentification par Passkey',
  'POST /api/v1/auth/passkey/verify': 'authentification par Passkey',
  'POST /api/v1/confirmation': 'jeton à usage unique',
  'POST /api/v1/simulation-confirmation': 'jeton à usage unique',
  'GET /api/v1/share/:token': 'jeton de partage (404 uniforme)',
  'GET /api/v1/share/:token/download': 'jeton de partage (404 uniforme)',
  'POST /api/v1/referent/exchange': 'jeton de lien référent',
  'POST /api/v1/referent/otp/request': 'session référent partielle',
  'POST /api/v1/referent/otp/verify': 'session référent partielle',
};
const key = (r: { method: string; url: string }) => `${r.method} ${r.url}`;

let app: FastifyInstance;

beforeEach(async () => {
  await resetDb();
  ({ app } = await makeApp());
});
afterEach(() => app.close());

describe('refus par défaut', () => {
  it('toute route est gardée, sauf liste publique justifiée', () => {
    const unguarded = app.routeTable.filter((r) => !r.guarded).map(key);
    const unexpected = unguarded.filter((k) => !(k in PUBLIC));
    expect(unexpected, 'routes sans garde non justifiées').toEqual([]);
    // La liste publique ne doit pas contenir de route disparue (elle serait un trou en puissance).
    const known = new Set(app.routeTable.map(key));
    expect(Object.keys(PUBLIC).filter((k) => !known.has(k))).toEqual([]);
  });

  it('sans session : aucune route n’aboutit à un succès ni à une erreur serveur', async () => {
    const anon = client(app);
    const bad: string[] = [];
    for (const r of app.routeTable) {
      if (r.url === '/metrics' && r.method === 'GET') continue;
      const url = r.url.replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000000000');
      const res = await anon.call(
        r.method as 'GET',
        url,
        r.method === 'GET' || r.method === 'DELETE' ? undefined : {},
      );
      const open = ['GET /health', 'GET /health/live', 'GET /health/ready'].includes(key(r));
      const ok = res.statusCode >= 400 && res.statusCode < 500;
      if (res.statusCode >= 500 || (!open && !ok && !(key(r) in PUBLIC && res.statusCode < 400))) {
        bad.push(`${key(r)} → ${res.statusCode}`);
      }
      if (!(key(r) in PUBLIC) && res.statusCode < 400) bad.push(`${key(r)} → ${res.statusCode}`);
    }
    expect(bad).toEqual([]);
  });

  it('une session partielle (mot de passe seul) n’ouvre aucune route d’administration', async () => {
    await seedOwner();
    const c = client(app);
    await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
    const bad: string[] = [];
    for (const r of app.routeTable) {
      if (key(r) in PUBLIC || !r.url.startsWith('/api/v1/') || r.url.includes('/referent/'))
        continue;
      if (r.url.startsWith('/api/v1/auth/')) continue; // gérées par leur propre étape
      const url = r.url.replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000000000');
      const res = await c.call(
        r.method as 'GET',
        url,
        r.method === 'GET' || r.method === 'DELETE' ? undefined : {},
      );
      if (res.statusCode < 400 || res.statusCode >= 500) bad.push(`${key(r)} → ${res.statusCode}`);
    }
    expect(bad).toEqual([]);
  });
});

describe('journaux', () => {
  it('aucun secret (mot de passe, code, cookie, jeton CSRF, clé) dans les journaux, même en trace', async () => {
    const lines: string[] = [];
    const logged = await makeApp(undefined, { logLevel: 'trace' }, new RecordingMailer(), {
      logStream: { write: (l: string) => void lines.push(l) },
    });
    const { clock } = logged;
    const logApp = logged.app;
    const owner = await seedOwner();
    const c = await loginFull(logApp, owner, clock);
    const code = totpNow(owner.totpSecret, clock);
    const key = await c.call('POST', '/api/v1/backups/key');
    const secretKey = (key.json() as { key: string }).key;
    await c.call('POST', '/api/v1/backups', {});
    await c.call('POST', '/api/v1/auth/login', {
      email: EMAIL,
      password: 'mauvais mot de passe 123',
    });
    await c.call('GET', '/api/v1/system/status');
    await logApp.close();
    const logs = lines.join('\n');
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of [
      PASSWORD,
      'mauvais mot de passe 123',
      owner.totpSecret,
      code,
      secretKey,
      c.csrf!,
      c.cookie!.split('=')[1]!,
      ...owner.recoveryCodes,
    ]) {
      expect(logs.includes(secret), 'secret présent dans les journaux').toBe(false);
    }
  });
});
