import type { ContinuityStatus, DocumentSummary, FolderDetail } from '@relais/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type Client,
  type FakeClock,
  type SeededOwner,
  RecordingCourier,
  db,
  keyring,
  loginFull,
  makeApp,
  makeContinuity,
  referentClient,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';
import { AuditService } from '../identity/application/audit.service.js';
import { composeDirectory } from './compose.js';

let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;
let courier: RecordingCourier;
let svc: ReturnType<typeof makeContinuity>;
let shared: ReturnType<typeof composeDirectory>;

interface Person {
  id: string;
  email: string;
}
let alice: Person;
let bob: Person;
let rootA: string;
let rootB: string;
let childA: string;
let docA: DocumentSummary;
let docB: DocumentSummary;

beforeEach(async () => {
  await resetDb();
  courier = new RecordingCourier();
  ({ app, clock } = await makeApp(undefined, {}, undefined, { courier }));
  shared = composeDirectory({ db, clock, keyring, audit: new AuditService(db, clock) });
  svc = makeContinuity(clock, courier, shared.directory, undefined, shared.hook);
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
  await fixtures();
});
afterAll(() => db.$disconnect());

const json = <T>(r: { json: () => unknown }) => r.json() as T;
const status = async () =>
  JSON.parse(JSON.stringify(await svc.continuity.status())) as ContinuityStatus;
const relog = async () => {
  admin = await loginFull(app, owner, clock);
};
const lastCode = (to: string) =>
  courier.sent
    .filter((m) => m.to === to)
    .map((m) => /\b(\d{6})\b/.exec(m.text)?.[1])
    .filter(Boolean)
    .at(-1)!;
const tokenFor = (to: string) =>
  courier.sent
    .filter((m) => m.to === to && m.text.includes('/acces#t='))
    .map((m) => /acces#t=([A-Za-z0-9_-]+)/.exec(m.text)![1]!)
    .at(-1)!;
const realToken = async (email: string) => {
  const row = await db.trustedEmail.findFirstOrThrow({ where: { email }, include: { link: true } });
  return keyring.open(row.link!.sealed, `access-link:${row.id}`);
};

async function person(name: string, email: string, share = false): Promise<Person> {
  const created = json<{ id: string }>(
    await admin.call('POST', '/api/v1/trusted-users', { displayName: `${name} Exemple` }),
  );
  await admin.call('PATCH', `/api/v1/trusted-users/${created.id}`, {
    firstName: name,
    phone: '0102030405',
    shareContact: share,
    welcomeMessage: `Bonjour ${name}`,
  });
  const added = json<{ id: string }>(
    await admin.call('POST', `/api/v1/trusted-users/${created.id}/emails`, { email }),
  );
  const ok = await admin.call(
    'POST',
    `/api/v1/trusted-users/${created.id}/emails/${added.id}/verify`,
    { code: lastCode(email) },
  );
  expect(ok.statusCode).toBe(200);
  return { id: created.id, email };
}

const upload = (folderId: string, name: string, body: string) =>
  admin.call('POST', `/api/v1/folders/${folderId}/documents`, body, {
    'content-type': 'application/octet-stream',
    'x-file-name': encodeURIComponent(name),
  });

async function fixtures(): Promise<void> {
  const mk = async (name: string, parentId?: string) =>
    json<FolderDetail>(
      await admin.call('POST', '/api/v1/folders', {
        template: 'generic',
        name,
        ...(parentId ? { parentId } : {}),
      }),
    );
  rootA = (await mk('Dossier A')).id;
  rootB = (await mk('Secret B')).id;
  childA = (await mk('Enfant A', rootA)).id;
  alice = await person('Alice', 'alice@exemple.test', true);
  bob = await person('Bob', 'bob@exemple.test');
  await admin.call('PUT', `/api/v1/roots/${rootA}/grants`, { trustedUserIds: [alice.id] });
  await admin.call('PUT', `/api/v1/roots/${rootB}/grants`, { trustedUserIds: [bob.id] });
  await admin.call('PATCH', `/api/v1/folders/${rootA}`, {
    version: 1,
    instructions: 'Instructions A',
    bitwardenRefs: ['coffre-a'],
  });
  docA = json(await upload(rootA, 'contrat-a.txt', 'contenu A'));
  docB = json(await upload(rootB, 'contrat-secret-b.txt', 'contenu B'));
  await admin.call('POST', `/api/v1/folders/${rootA}/procedures`, {
    kind: 'install',
    title: 'Procédure A',
    body: 'Étapes A',
  });
  const c = json<{ id: string }>(
    await admin.call('POST', '/api/v1/contacts', { name: 'Hébergeur', notes: 'NOTE PRIVEE' }),
  );
  await admin.call('PUT', `/api/v1/folders/${rootA}/contacts/${c.id}`, {});
}

/** Pousse le plan jusqu'à l'activation (quatre échéances) avec remise des e-mails. */
async function drive(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const s = await status();
    if (!s.nextDueAt) break;
    clock.set(new Date(s.nextDueAt));
    await svc.continuity.tick();
    await svc.delivery.deliverDue();
  }
}
async function activate(): Promise<void> {
  await admin.call('POST', '/api/v1/continuity/arm');
  await drive();
  expect((await status()).state).toBe('CONTINUITY_ACTIVE');
  await relog();
}
/** Reprise de contrôle puis nouvelle activation. */
async function reactivate(): Promise<void> {
  await admin.call('POST', '/api/v1/continuity/takeover');
  await relog();
  await admin.call('POST', '/api/v1/continuity/arm');
  await drive();
  await relog();
}

async function enter(who: Person): Promise<Client> {
  const c = referentClient(app);
  const res = await c.call('POST', '/api/v1/referent/exchange', { token: tokenFor(who.email) });
  expect(res.statusCode).toBe(200);
  return c;
}

describe('adresses et liens (administration)', () => {
  it('le code vérifie l’adresse et crée le lien ; le lien n’est jamais exposé', async () => {
    const d = json<{ emails: { verified: boolean; link: string }[]; welcomeMessage: string }>(
      await admin.call('GET', `/api/v1/trusted-users/${alice.id}`),
    );
    expect(d.emails[0]).toMatchObject({ verified: true, link: 'active' });
    expect(d.welcomeMessage).toBe('Bonjour Alice');
    const link = await db.accessLink.findFirstOrThrow();
    expect(link.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(d)).not.toContain(link.sealed);
  });

  it('code invalide, expiré, trop d’essais ; adresse en double ou réservée', async () => {
    const u = json<{ id: string }>(
      await admin.call('POST', '/api/v1/trusted-users', { displayName: 'Camille' }),
    );
    const add = (email: string) =>
      admin.call('POST', `/api/v1/trusted-users/${u.id}/emails`, { email });
    expect((await add('alice@exemple.test')).json().code).toBe('email_in_use');
    expect((await add('Proprietaire@Exemple.test')).json().code).toBe('email_reserved');
    await db.testAddress.create({ data: { email: 'test@exemple.test', verifiedAt: new Date() } });
    expect((await add('test@exemple.test')).json().code).toBe('email_reserved');
    const e = json<{ id: string }>(await add('camille@exemple.test'));
    const verify = (code: string) =>
      admin.call('POST', `/api/v1/trusted-users/${u.id}/emails/${e.id}/verify`, { code });
    const resend = () => admin.call('POST', `/api/v1/trusted-users/${u.id}/emails/${e.id}/resend`);
    const good = lastCode('camille@exemple.test');
    const bad = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await verify(bad)).statusCode).toBe(422);
    expect((await verify(good)).json().code).toBe('code_expired');
    expect((await resend()).statusCode).toBe(204);
    clock.advance(16 * 60_000);
    await relog();
    expect((await verify(lastCode('camille@exemple.test'))).json().code).toBe('code_expired');
    await resend();
    expect((await verify(lastCode('camille@exemple.test'))).statusCode).toBe(200);
    expect((await verify('123456')).json().code).toBe('already_verified');
    expect((await resend()).json().code).toBe('already_verified');
  });

  it('au plus cinq adresses ; adresse d’une autre personne inaccessible ; SMTP indisponible', async () => {
    for (let i = 0; i < 4; i++)
      await admin.call('POST', `/api/v1/trusted-users/${alice.id}/emails`, {
        email: `a${i}@exemple.test`,
      });
    const res = await admin.call('POST', `/api/v1/trusted-users/${alice.id}/emails`, {
      email: 'a9@exemple.test',
    });
    expect(res.json().code).toBe('too_many_emails');
    const bobEmail = (await db.trustedEmail.findFirstOrThrow({ where: { trustedUserId: bob.id } }))
      .id;
    expect(
      (
        await admin.call('POST', `/api/v1/trusted-users/${alice.id}/emails/${bobEmail}/verify`, {
          code: '123456',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await admin.call('POST', '/api/v1/trusted-users/inconnu/emails', {
          email: 'x@exemple.test',
        })
      ).statusCode,
    ).toBe(404);
    courier.failNext = 1;
    const down = await admin.call('POST', `/api/v1/trusted-users/${bob.id}/emails`, {
      email: 'b9@exemple.test',
    });
    expect(down.statusCode).toBe(502);
  });

  it('profil : mise à jour, personne inconnue, champs inconnus refusés', async () => {
    const ok = await admin.call('PATCH', `/api/v1/trusted-users/${alice.id}`, {
      label: 'Famille',
      phone: null,
      welcomeMessage: null,
    });
    expect(ok.json()).toMatchObject({ label: 'Famille', phone: null, welcomeMessage: null });
    expect(
      (await admin.call('PATCH', '/api/v1/trusted-users/inconnu', { label: 'x' })).statusCode,
    ).toBe(404);
    expect(
      (await admin.call('PATCH', `/api/v1/trusted-users/${alice.id}`, { role: 'admin' }))
        .statusCode,
    ).toBe(422);
    expect((await admin.call('GET', '/api/v1/trusted-users/inconnu')).statusCode).toBe(404);
  });

  it('régénération, révocation, retrait : sensibles (réauthentification) et audités', async () => {
    const email = await db.trustedEmail.findFirstOrThrow({ where: { trustedUserId: alice.id } });
    const base = `/api/v1/trusted-users/${alice.id}/emails/${email.id}`;
    clock.advance(11 * 60_000); // au-delà de la fenêtre de réauthentification récente
    const stale = await admin.call('POST', `${base}/link/revoke`);
    expect(stale.statusCode).toBeGreaterThanOrEqual(401);
    await relog();
    const before = (await db.accessLink.findFirstOrThrow({ where: { trustedEmailId: email.id } }))
      .tokenHash;
    expect((await admin.call('POST', `${base}/link/regenerate`)).json().link).toBe('active');
    expect(
      (await db.accessLink.findFirstOrThrow({ where: { trustedEmailId: email.id } })).tokenHash,
    ).not.toBe(before);
    expect((await admin.call('POST', `${base}/link/revoke`)).json().link).toBe('revoked');
    expect((await admin.call('POST', `${base}/link/revoke`)).json().code).toBe('no_active_link');
    expect((await admin.call('POST', `${base}/link/regenerate`)).json().link).toBe('active');
    expect((await admin.call('DELETE', base)).statusCode).toBe(204);
    expect((await admin.call('DELETE', base)).statusCode).toBe(404);
    const types = (await db.auditEvent.findMany()).map((e) => e.type);
    for (const t of ['trusted.link_regenerated', 'trusted.link_revoked', 'trusted.email_removed'])
      expect(types).toContain(t);
    const pending = json<{ id: string }>(
      await admin.call('POST', `/api/v1/trusted-users/${bob.id}/emails`, {
        email: 'nv@exemple.test',
      }),
    );
    expect(
      (
        await admin.call(
          'POST',
          `/api/v1/trusted-users/${bob.id}/emails/${pending.id}/link/regenerate`,
        )
      ).json().code,
    ).toBe('not_verified');
  });

  it('une adresse de test ne peut pas être celle d’une personne de confiance', async () => {
    const res = await admin.call('POST', '/api/v1/notifications/test-addresses', {
      email: 'ALICE@exemple.test',
    });
    expect(res.json().code).toBe('real_recipient');
  });
});

describe('accès par lien', () => {
  it('chaque adresse reçoit SON lien ; le jeton n’est ni en clair en base, ni dans l’audit', async () => {
    await activate();
    const notices = courier.sent.filter((m) => m.subject.includes('activé'));
    expect(notices.map((m) => m.to).sort()).toEqual(['alice@exemple.test', 'bob@exemple.test']);
    const a = tokenFor('alice@exemple.test');
    const b = tokenFor('bob@exemple.test');
    expect(a).not.toBe(b);
    const mailA = notices.find((m) => m.to === 'alice@exemple.test')!;
    expect(mailA.text).not.toContain(b);
    expect(mailA.text).not.toContain('bob@');
    const dump = JSON.stringify([
      await db.accessLink.findMany(),
      await db.auditEvent.findMany(),
      await db.outbox.findMany(),
    ]);
    expect(dump).not.toContain(a);
    expect(dump).not.toContain(b);
  });

  it('avant activation, en maintenance ou en verrouillage : accès fermé', async () => {
    const attempt = async () =>
      referentClient(app).call('POST', '/api/v1/referent/exchange', {
        token: await realToken('alice@exemple.test'),
      });
    expect((await attempt()).json().code).toBe('access_unavailable');
    await activate();
    expect((await attempt()).statusCode).toBe(200);
    await admin.call('POST', '/api/v1/continuity/maintenance/start');
    expect((await attempt()).statusCode).toBe(403);
    await admin.call('POST', '/api/v1/continuity/maintenance/end');
    await db.owner.update({ where: { id: owner.id }, data: { lockdownAt: clock.now() } });
    expect((await attempt()).statusCode).toBe(403);
  });

  it('jeton inconnu, mal formé ou révoqué : refus indiscernable, sans cookie', async () => {
    await activate();
    const c = referentClient(app);
    for (const token of ['a'.repeat(43), 'court']) {
      const res = await c.call('POST', '/api/v1/referent/exchange', { token });
      expect([401, 422]).toContain(res.statusCode);
      expect(res.cookies).toHaveLength(0);
    }
    const email = await db.trustedEmail.findFirstOrThrow({ where: { trustedUserId: alice.id } });
    await admin.call('POST', `/api/v1/trusted-users/${alice.id}/emails/${email.id}/link/revoke`);
    const res = await c.call('POST', '/api/v1/referent/exchange', {
      token: tokenFor('alice@exemple.test'),
    });
    expect(res.json().code).toBe('invalid_link');
  });

  it('l’échange ouvre une session : cookie HttpOnly strict, pas de cache, profil et accueil', async () => {
    await activate();
    const c = referentClient(app);
    const res = await c.call('POST', '/api/v1/referent/exchange', {
      token: tokenFor('alice@exemple.test'),
    });
    const cookie = res.cookies.find((k) => k.name.includes('relais_referent'))!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/' });
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.json()).toMatchObject({
      displayName: 'Alice Exemple',
      welcomeMessage: 'Bonjour Alice',
      email: 'a***@exemple.test',
      ownerFirstName: 'Camille',
    });
    const me = await c.call('GET', '/api/v1/referent/session');
    expect(me.statusCode).toBe(200);
    expect(JSON.stringify(me.json())).not.toContain('alice@exemple.test');
    const link = await db.accessLink.findFirstOrThrow({
      where: { trustedEmail: { trustedUserId: alice.id } },
    });
    expect(link.lastUsedAt).not.toBeNull();
  });

  it('le lien reste valable après des années et à la réactivation ; les sessions précédentes sont mortes', async () => {
    await activate();
    const first = await enter(alice);
    await admin.call('POST', '/api/v1/continuity/takeover');
    expect((await first.call('GET', '/api/v1/referent/session')).statusCode).toBe(401);
    clock.advance(3 * 365 * 86_400_000);
    await relog();
    const hors = await referentClient(app).call('POST', '/api/v1/referent/exchange', {
      token: tokenFor('alice@exemple.test'),
    });
    expect(hors.statusCode).toBe(403);
    await admin.call('POST', '/api/v1/continuity/arm');
    await drive();
    await relog();
    expect((await status()).state).toBe('CONTINUITY_ACTIVE');
    const again = referentClient(app);
    const res = await again.call('POST', '/api/v1/referent/exchange', {
      token: tokenFor('alice@exemple.test'),
    });
    expect(res.statusCode).toBe(200);
    expect((await first.call('GET', '/api/v1/referent/session')).statusCode).toBe(401);
    expect((await again.call('GET', '/api/v1/referent/session')).statusCode).toBe(200);
  });

  it('inactivité de 60 minutes et durée maximale de 24 heures', async () => {
    await activate();
    const idle = await enter(alice);
    clock.advance(30 * 60_000);
    expect((await idle.call('GET', '/api/v1/referent/session')).statusCode).toBe(200);
    clock.advance(61 * 60_000);
    expect((await idle.call('GET', '/api/v1/referent/session')).statusCode).toBe(401);
    const long = await enter(alice);
    for (let i = 0; i < 26; i++) {
      clock.advance(55 * 60_000);
      expect((await long.call('GET', '/api/v1/referent/session')).statusCode).toBe(200);
    }
    clock.advance(15 * 60_000); // 26 × 55 min + 15 min > 24 h
    expect((await long.call('GET', '/api/v1/referent/session')).statusCode).toBe(401);
  });

  it('déconnexion, révocation administrateur et verrouillage coupent la session', async () => {
    await activate();
    const a = await enter(alice);
    expect((await a.call('POST', '/api/v1/referent/logout')).statusCode).toBe(204);
    expect((await a.call('GET', '/api/v1/referent/session')).statusCode).toBe(401);
    const b = await enter(bob);
    const rev = await admin.call('POST', `/api/v1/trusted-users/${bob.id}/revoke-sessions`);
    expect(rev.json().revoked).toBe(1);
    expect((await b.call('GET', '/api/v1/referent/session')).statusCode).toBe(401);
    expect(
      (await admin.call('POST', '/api/v1/trusted-users/inconnu/revoke-sessions')).statusCode,
    ).toBe(404);
    const c = await enter(alice);
    await db.owner.update({ where: { id: owner.id }, data: { lockdownAt: clock.now() } });
    expect((await c.call('GET', '/api/v1/referent/session')).statusCode).toBe(401);
  });

  it('lien régénéré ou adresse retirée : ancien lien et sessions coupés', async () => {
    await activate();
    const a = await enter(alice);
    const old = tokenFor('alice@exemple.test');
    const email = await db.trustedEmail.findFirstOrThrow({ where: { trustedUserId: alice.id } });
    await admin.call(
      'POST',
      `/api/v1/trusted-users/${alice.id}/emails/${email.id}/link/regenerate`,
    );
    expect((await a.call('GET', '/api/v1/referent/session')).statusCode).toBe(401);
    expect(
      (await referentClient(app).call('POST', '/api/v1/referent/exchange', { token: old }))
        .statusCode,
    ).toBe(401);
    const b = referentClient(app);
    const fresh = await realToken('alice@exemple.test');
    expect((await b.call('POST', '/api/v1/referent/exchange', { token: fresh })).statusCode).toBe(
      200,
    );
    await admin.call('DELETE', `/api/v1/trusted-users/${alice.id}/emails/${email.id}`);
    expect((await b.call('GET', '/api/v1/referent/session')).statusCode).toBe(401);
  });

  it('CSRF et origine des mutations ; cookies administrateur et référent sans effet croisé', async () => {
    await activate();
    const a = await enter(alice);
    const noCsrf = await a.call('POST', '/api/v1/referent/logout', undefined, {
      'x-csrf-token': 'faux',
    });
    expect(noCsrf.json().code).toBe('csrf_invalid');
    const badOrigin = await a.call('POST', '/api/v1/referent/logout', undefined, {
      origin: 'http://evil.test',
    });
    expect(badOrigin.json().code).toBe('origin_refused');
    expect((await admin.call('GET', '/api/v1/referent/session')).statusCode).toBe(401);
    expect((await a.call('GET', '/api/v1/folders')).statusCode).toBe(401);
    expect((await a.call('GET', `/api/v1/trusted-users/${alice.id}`)).statusCode).toBe(401);
    expect((await a.call('GET', '/api/v1/continuity')).statusCode).toBe(401);
  });
});

describe('refus par défaut', () => {
  const routes: [string, string][] = [
    ['GET', '/api/v1/trusted-users/x'],
    ['PATCH', '/api/v1/trusted-users/x'],
    ['POST', '/api/v1/trusted-users/x/emails'],
    ['POST', '/api/v1/trusted-users/x/emails/y/resend'],
    ['POST', '/api/v1/trusted-users/x/emails/y/verify'],
    ['DELETE', '/api/v1/trusted-users/x/emails/y'],
    ['POST', '/api/v1/trusted-users/x/emails/y/link/regenerate'],
    ['POST', '/api/v1/trusted-users/x/emails/y/link/revoke'],
    ['POST', '/api/v1/trusted-users/x/revoke-sessions'],
    ['GET', '/api/v1/folders/x/tasks'],
    ['POST', '/api/v1/folders/x/tasks'],
    ['PATCH', '/api/v1/task-definitions/x'],
    ['DELETE', '/api/v1/task-definitions/x'],
    ['GET', '/api/v1/activations/latest/tasks'],
  ];
  const referentRoutes: [string, string][] = [
    ['GET', '/api/v1/referent/session'],
    ['POST', '/api/v1/referent/logout'],
    ['GET', '/api/v1/referent/dashboard'],
    ['GET', '/api/v1/referent/folders'],
    ['GET', '/api/v1/referent/folders/x'],
    ['GET', '/api/v1/referent/folders/x/procedures'],
    ['GET', '/api/v1/referent/folders/x/contacts'],
    ['GET', '/api/v1/referent/folders/x/documents'],
    ['GET', '/api/v1/referent/documents/x/content'],
    ['GET', '/api/v1/referent/search?q=ab'],
    ['GET', '/api/v1/referent/directory'],
    ['GET', '/api/v1/referent/tasks'],
    ['GET', '/api/v1/referent/tasks/x'],
    ['PATCH', '/api/v1/referent/tasks/x/status'],
    ['POST', '/api/v1/referent/tasks/x/comments'],
    ['POST', '/api/v1/referent/folders/x/tasks'],
    ['POST', '/api/v1/referent/otp/request'],
    ['POST', '/api/v1/referent/otp/verify'],
    ['POST', '/api/v1/referent/exports'],
  ];
  const body = (url: string): object => {
    if (url.endsWith('/exports')) return {};
    if (url.endsWith('/status')) return { status: 'DONE' };
    if (url.endsWith('/comments')) return { comment: 'x' };
    if (url.endsWith('/verify')) return { code: '123456' };
    if (url.endsWith('/request')) return { action: 'export' };
    if (url.endsWith('/emails')) return { email: 'x@exemple.test' };
    if (url.includes('/tasks') || url.includes('task-definitions')) return { title: 'x' };
    return { displayName: 'x' };
  };
  const hit = (method: string, url: string) =>
    app.inject({
      method: method as 'GET',
      url,
      payload: method === 'GET' || method === 'DELETE' ? undefined : body(url),
      headers: { origin: 'http://localhost:4200' },
    });
  it.each(routes)('administration anonyme : %s %s → 401', async (method, url) => {
    expect((await hit(method, url)).statusCode).toBe(401);
  });
  it.each(referentRoutes)('espace référent anonyme : %s %s → 401', async (method, url) => {
    expect((await hit(method, url)).statusCode).toBe(401);
  });
  it('l’échange public exige un jeton bien formé', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/referent/exchange',
      payload: {},
      headers: { origin: 'http://localhost:4200' },
    });
    expect(res.statusCode).toBe(422);
  });
});

describe('droits par racine (espace référent)', () => {
  it('liste, fiche, procédures, documents : uniquement la racine accordée et ses descendants', async () => {
    await activate();
    const a = await enter(alice);
    const list = json<{ folders: { id: string }[] }>(
      await a.call('GET', '/api/v1/referent/folders'),
    );
    expect(list.folders.map((f) => f.id).sort()).toEqual([childA, rootA].sort());
    const detail = json<{ instructions: string; bitwardenRefs: string[] }>(
      await a.call('GET', `/api/v1/referent/folders/${rootA}`),
    );
    expect(detail.instructions).toBe('Instructions A');
    expect(detail.bitwardenRefs).toEqual(['coffre-a']);
    expect((await a.call('GET', `/api/v1/referent/folders/${childA}`)).statusCode).toBe(200);
    const procs = json<{ procedures: { title: string }[] }>(
      await a.call('GET', `/api/v1/referent/folders/${rootA}/procedures`),
    );
    expect(procs.procedures[0]?.title).toBe('Procédure A');
    const docs = json<{ documents: { id: string }[] }>(
      await a.call('GET', `/api/v1/referent/folders/${rootA}/documents`),
    );
    expect(docs.documents.map((d) => d.id)).toEqual([docA.id]);
    const dl = await a.call('GET', `/api/v1/referent/documents/${docA.id}/content`);
    expect(dl.body).toBe('contenu A');
    expect(dl.headers['content-disposition']).toContain('attachment');
    expect(dl.headers['content-security-policy']).toContain("default-src 'none'");
    const part = await a.call('GET', `/api/v1/referent/documents/${docA.id}/content`, undefined, {
      range: 'bytes=0-2',
    });
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe('con');
    expect(await db.auditEvent.count({ where: { actor: `trusted:${alice.id}` } })).toBeGreaterThan(
      0,
    );
  });

  it('aucun accès, nom ni métadonnée d’un dossier interdit : accès direct, recherche, tâches, documents', async () => {
    await activate();
    const a = await enter(alice);
    for (const url of [
      `/api/v1/referent/folders/${rootB}`,
      `/api/v1/referent/folders/${rootB}/procedures`,
      `/api/v1/referent/folders/${rootB}/contacts`,
      `/api/v1/referent/folders/${rootB}/documents`,
      `/api/v1/referent/documents/${docB.id}/content`,
      '/api/v1/referent/folders/inconnu',
    ]) {
      const res = await a.call('GET', url);
      expect(res.statusCode, url).toBe(404);
      expect(res.body).not.toContain('Secret B');
    }
    for (const term of ['Secret', 'secret-b', 'contenu']) {
      const r = await a.call('GET', `/api/v1/referent/search?q=${term}`);
      expect(r.body).not.toContain('Secret B');
      expect(r.body).not.toContain('contrat-secret-b');
    }
    const search = json<{ documents: unknown[] }>(
      await a.call('GET', '/api/v1/referent/search?q=contrat'),
    );
    expect(search.documents).toHaveLength(1);
    expect((await a.call('GET', '/api/v1/referent/search?q=a')).statusCode).toBe(422);
    const mine = await a.call('GET', '/api/v1/referent/folders?search=B');
    expect(mine.body).not.toContain('Secret B');
  });

  it('la recherche couvre dossiers, procédures, contacts et documents autorisés', async () => {
    await activate();
    const a = await enter(alice);
    const r = json<{
      folders: unknown[];
      procedures: unknown[];
      contacts: unknown[];
      documents: unknown[];
    }>(await a.call('GET', '/api/v1/referent/search?q=proc%C3%A9'));
    expect(r.procedures).toHaveLength(1);
    expect(r.contacts).toHaveLength(0);
    const h = json<{ contacts: unknown[] }>(
      await a.call('GET', '/api/v1/referent/search?q=h%C3%A9b'),
    );
    expect(h.contacts).toHaveLength(1);
    const d = json<{ folders: unknown[] }>(
      await a.call('GET', '/api/v1/referent/search?q=dossier'),
    );
    expect(d.folders).toHaveLength(1);
  });

  it('les notes des contacts ne sont jamais exposées ; l’administrateur les voit', async () => {
    await activate();
    const a = await enter(alice);
    const res = await a.call('GET', `/api/v1/referent/folders/${rootA}/contacts`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Hébergeur');
    expect(res.body).not.toContain('NOTE PRIVEE');
    expect((await admin.call('GET', `/api/v1/folders/${rootA}/contacts`)).body).toContain(
      'NOTE PRIVEE',
    );
  });

  it('retirer un droit coupe l’accès immédiatement (revérifié à chaque requête)', async () => {
    await activate();
    const a = await enter(alice);
    await admin.call('PUT', `/api/v1/roots/${rootA}/grants`, { trustedUserIds: [] });
    expect((await a.call('GET', `/api/v1/referent/folders/${rootA}`)).statusCode).toBe(404);
    expect((await a.call('GET', `/api/v1/referent/documents/${docA.id}/content`)).statusCode).toBe(
      404,
    );
  });

  it('annuaire : soi-même et les personnes qui partagent leurs coordonnées', async () => {
    await activate();
    const b = await enter(bob);
    const dir = json<{ people: { displayName: string }[] }>(
      await b.call('GET', '/api/v1/referent/directory'),
    );
    expect(dir.people.map((p) => p.displayName).sort()).toEqual(['Alice Exemple', 'Bob Exemple']);
    const a = await enter(alice);
    const dirA = json<{ people: { displayName: string; self: boolean }[] }>(
      await a.call('GET', '/api/v1/referent/directory'),
    );
    expect(dirA.people.map((p) => p.displayName)).toEqual(['Alice Exemple']);
    expect(dirA.people[0]?.self).toBe(true);
  });
});

describe('code à usage unique et export documentaire', () => {
  const otp = async (c: Client, who: Person) => {
    expect(
      (await c.call('POST', '/api/v1/referent/otp/request', { action: 'export' })).statusCode,
    ).toBe(204);
    return lastCode(who.email);
  };
  const exportAll = (c: Client, folderId?: string) =>
    c.call('POST', '/api/v1/referent/exports', folderId ? { folderId } : {});

  it('sans code refusé ; avec code : archive des seuls dossiers autorisés ; usage unique', async () => {
    await activate();
    const a = await enter(alice);
    expect((await exportAll(a)).json().code).toBe('otp_required');
    const code = await otp(a, alice);
    const mails = courier.sent.filter((m) => m.subject.includes('code de confirmation'));
    expect(mails.at(-1)?.to).toBe('alice@exemple.test');
    expect((await a.call('POST', '/api/v1/referent/otp/verify', { code })).statusCode).toBe(204);
    const zip = await exportAll(a);
    expect(zip.statusCode).toBe(200);
    expect(zip.headers['content-type']).toBe('application/zip');
    const raw = zip.rawPayload;
    expect(raw.readUInt32LE(0)).toBe(0x04034b50);
    const text = raw.toString('latin1');
    expect(text).toContain('contrat-a.txt');
    expect(text).toContain('contenu A');
    expect(text).toContain('Instructions A');
    expect(text).not.toContain('Secret B');
    expect(text).not.toContain('contrat-secret-b');
    expect(text).not.toContain('NOTE PRIVEE');
    expect(text).not.toContain(tokenFor('alice@exemple.test'));
    expect(text).not.toContain('/acces#t=');
    expect((await exportAll(a)).json().code).toBe('otp_required');
    expect(await db.auditEvent.count({ where: { type: 'referent.export' } })).toBe(1);
  });

  it('export d’un dossier ; interdit ou inconnu : 404 sans consommer le code ; noms de documents en double', async () => {
    await upload(childA, 'contrat-a.txt', 'autre contenu');
    await upload(childA, 'contrat-a.txt', 'encore un');
    await activate();
    const a = await enter(alice);
    const code = await otp(a, alice);
    await a.call('POST', '/api/v1/referent/otp/verify', { code });
    expect((await exportAll(a, rootB)).statusCode).toBe(404);
    expect((await exportAll(a, 'inconnu')).statusCode).toBe(404);
    const ok = await exportAll(a, childA);
    expect(ok.statusCode).toBe(200);
    const text = ok.rawPayload.toString('latin1');
    expect(text).toContain('Enfant A');
    expect(text).not.toContain('Instructions A');
    expect((text.match(/contrat-a\.txt/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('code erroné, expiré, trop d’essais, lié à la session ; renvoi rapproché refusé', async () => {
    await activate();
    const a = await enter(alice);
    const code = await otp(a, alice);
    expect(
      (await a.call('POST', '/api/v1/referent/otp/request', { action: 'export' })).statusCode,
    ).toBe(429);
    const bad = code === '000000' ? '111111' : '000000';
    expect((await a.call('POST', '/api/v1/referent/otp/verify', { code: bad })).statusCode).toBe(
      422,
    );
    expect(await db.auditEvent.count({ where: { type: 'referent.otp_failed' } })).toBe(1);
    // Le code d'une autre session ne vaut rien.
    const a2 = await enter(alice);
    await otp(a2, alice);
    expect((await a2.call('POST', '/api/v1/referent/otp/verify', { code })).statusCode).toBe(422);
    for (let i = 0; i < 4; i++) await a.call('POST', '/api/v1/referent/otp/verify', { code: bad });
    expect((await a.call('POST', '/api/v1/referent/otp/verify', { code })).json().code).toBe(
      'code_expired',
    );
    clock.advance(31_000);
    const fresh = await otp(a, alice);
    clock.advance(11 * 60_000);
    expect((await a.call('POST', '/api/v1/referent/otp/verify', { code: fresh })).json().code).toBe(
      'code_expired',
    );
    expect(
      (await a.call('POST', '/api/v1/referent/otp/verify', { code: '123456' })).json().code,
    ).toBe('code_expired');
  });

  it('l’autorisation obtenue expire ; messagerie en panne : erreur explicite', async () => {
    await activate();
    const a = await enter(alice);
    const code = await otp(a, alice);
    await a.call('POST', '/api/v1/referent/otp/verify', { code });
    clock.advance(11 * 60_000);
    const b = await enter(alice);
    expect((await exportAll(b)).json().code).toBe('otp_required');
    courier.failNext = 1;
    expect(
      (await b.call('POST', '/api/v1/referent/otp/request', { action: 'export' })).statusCode,
    ).toBe(502);
  });

  it('export trop volumineux : refusé (limite configurable)', async () => {
    const small = await makeApp(undefined, { maxExportBytes: 1000 }, undefined, { courier });
    await activate();
    const c = referentClient(small.app);
    await c.call('POST', '/api/v1/referent/exchange', { token: tokenFor('alice@exemple.test') });
    const code = await otp(c, alice);
    await c.call('POST', '/api/v1/referent/otp/verify', { code });
    expect((await exportAll(c)).json().code).toBe('export_too_large');
  });
});

describe('tâches', () => {
  const def = (folderId: string, body: object) =>
    admin.call('POST', `/api/v1/folders/${folderId}/tasks`, body);
  const id = (r: { json: () => unknown }) => (r.json() as { id: string }).id;

  it('définitions : validation, dépendances sans cycle (y compris entre dossiers)', async () => {
    const t1 = id(
      await def(rootA, {
        title: 'Prévenir la banque',
        priority: 'critical',
        dueAfterDays: 2,
        assigneeId: alice.id,
      }),
    );
    const t2 = id(await def(rootB, { title: 'Clôturer le compte', prerequisiteIds: [t1] }));
    const t3 = id(await def(childA, { title: 'Archiver', prerequisiteIds: [t2, t1] }));
    const list = json<{ tasks: { id: string }[] }>(
      await admin.call('GET', `/api/v1/folders/${rootA}/tasks`),
    );
    expect(list.tasks.map((t) => t.id)).toEqual([t1]);
    const cycle = await admin.call('PATCH', `/api/v1/task-definitions/${t1}`, {
      prerequisiteIds: [t3],
    });
    expect(cycle.json().code).toBe('task_cycle');
    expect(
      (
        await admin.call('PATCH', `/api/v1/task-definitions/${t1}`, { prerequisiteIds: [t1] })
      ).json().code,
    ).toBe('task_cycle');
    expect((await def(rootA, { title: 'x', prerequisiteIds: ['inconnu'] })).statusCode).toBe(422);
    expect((await def(rootA, { title: 'x', assigneeId: 'inconnu' })).statusCode).toBe(422);
    expect((await def('inconnu', { title: 'x' })).statusCode).toBe(404);
    expect((await def(rootA, { title: '' })).statusCode).toBe(422);
    expect((await admin.call('GET', '/api/v1/folders/inconnu/tasks')).statusCode).toBe(404);
    const up = await admin.call('PATCH', `/api/v1/task-definitions/${t1}`, {
      title: 'Prévenir',
      dueAfterDays: null,
      assigneeId: null,
      prerequisiteIds: [],
      description: 'Détail',
      priority: 'high',
    });
    expect(up.json()).toMatchObject({
      title: 'Prévenir',
      dueAfterDays: null,
      assigneeId: null,
      version: 2,
    });
    expect(
      (await admin.call('PATCH', '/api/v1/task-definitions/inconnu', { title: 'x' })).statusCode,
    ).toBe(404);
    expect((await admin.call('DELETE', `/api/v1/task-definitions/${t3}`)).statusCode).toBe(204);
    expect((await admin.call('DELETE', `/api/v1/task-definitions/${t3}`)).statusCode).toBe(404);
  });

  it('activation : une instance par définition, échéance relative, historique conservé', async () => {
    const t1 = id(
      await def(rootA, { title: 'Prévenir la banque', priority: 'critical', dueAfterDays: 2 }),
    );
    await def(rootB, { title: 'Clôturer', prerequisiteIds: [t1] });
    await activate();
    const act = await db.activation.findFirstOrThrow();
    const inst = await db.taskInstance.findMany({ orderBy: { title: 'asc' } });
    expect(inst).toHaveLength(2);
    const first = inst.find((i) => i.title === 'Prévenir la banque')!;
    expect(first.dueAt?.getTime()).toBe(act.activatedAt.getTime() + 2 * 86_400_000);
    expect(first.status).toBe('TODO');
    const adminView = json<{ tasks: unknown[] }>(
      await admin.call('GET', '/api/v1/activations/latest/tasks'),
    );
    expect(adminView.tasks).toHaveLength(2);
    await reactivate();
    expect(await db.activation.count()).toBe(2);
    expect(await db.taskInstance.count()).toBe(4);
  });

  it('aucune activation : liste administrateur vide', async () => {
    expect(
      json<{ tasks: unknown[] }>(await admin.call('GET', '/api/v1/activations/latest/tasks')).tasks,
    ).toEqual([]);
  });

  it('états, commentaires, tâches complémentaires, historique, tableau de bord', async () => {
    await def(rootA, { title: 'Prévenir', priority: 'critical', assigneeId: alice.id });
    await def(rootA, { title: 'Autre', priority: 'low' });
    await def(rootA, { title: 'Urgent bis', priority: 'high' });
    await activate();
    const a = await enter(alice);
    const dash0 = json<{
      tasks: Record<string, number>;
      mine: number;
      progress: number;
      priority: { title: string }[];
      folders: number;
    }>(await a.call('GET', '/api/v1/referent/dashboard'));
    expect(dash0).toMatchObject({ mine: 1, progress: 0, folders: 2 });
    expect(dash0.tasks.TODO).toBe(3);
    expect(dash0.priority.map((t) => t.title)).toEqual(['Prévenir', 'Urgent bis']);
    const tasks = json<{
      tasks: { id: string; assignedToMe: boolean; assigneeName: string }[];
    }>(await a.call('GET', '/api/v1/referent/tasks?mine=1'));
    expect(tasks.tasks).toHaveLength(1);
    expect(tasks.tasks[0]).toMatchObject({ assignedToMe: true, assigneeName: 'Alice Exemple' });
    const inst = tasks.tasks[0]!.id;
    const patch = (status: string) =>
      a.call('PATCH', `/api/v1/referent/tasks/${inst}/status`, { status });
    const started = json<{ status: string; events: { type: string; actor: string }[] }>(
      await patch('IN_PROGRESS'),
    );
    expect(started.status).toBe('IN_PROGRESS');
    expect(started.events.at(-1)).toMatchObject({ type: 'status', actor: 'Alice Exemple' });
    await patch('IN_PROGRESS');
    const done = json<{ events: unknown[] }>(await patch('DONE'));
    expect(done.events).toHaveLength(2);
    expect(
      (await db.taskInstance.findUniqueOrThrow({ where: { id: inst } })).completedAt,
    ).not.toBeNull();
    await patch('TODO');
    expect(
      (await db.taskInstance.findUniqueOrThrow({ where: { id: inst } })).completedAt,
    ).toBeNull();
    const commented = json<{ events: { comment: string | null }[] }>(
      await a.call('POST', `/api/v1/referent/tasks/${inst}/comments`, {
        comment: ' Banque prévenue. ',
      }),
    );
    expect(commented.events.at(-1)?.comment).toBe('Banque prévenue.');
    const added = await a.call('POST', `/api/v1/referent/folders/${childA}/tasks`, {
      title: 'Appeler le notaire',
      priority: 'high',
    });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ complementary: true, priority: 'high', status: 'TODO' });
    const row = await db.taskInstance.findFirstOrThrow({ where: { definitionId: null } });
    expect(row.createdByTrustedId).toBe(alice.id);
    // Les tâches d'origine restent immuables : aucune route ne modifie titre, description ou priorité.
    expect(
      (await a.call('PATCH', `/api/v1/referent/tasks/${inst}`, { title: 'x' })).statusCode,
    ).toBe(404);
    expect(
      (
        await a.call('PATCH', `/api/v1/referent/tasks/${inst}/status`, {
          status: 'DONE',
          title: 'x',
        })
      ).statusCode,
    ).toBe(422);
    const filtered = json<{ tasks: unknown[] }>(
      await a.call('GET', `/api/v1/referent/tasks?status=TODO&priority=low&folderId=${rootA}`),
    );
    expect(filtered.tasks).toHaveLength(1);
    expect(
      json<{ tasks: unknown[] }>(await a.call('GET', `/api/v1/referent/tasks?folderId=${rootB}`))
        .tasks,
    ).toEqual([]);
    await a.call('PATCH', `/api/v1/referent/tasks/${row.id}/status`, { status: 'DROPPED' });
    const dash = json<{ tasks: Record<string, number> }>(
      await a.call('GET', '/api/v1/referent/dashboard'),
    );
    expect(dash.tasks.DROPPED).toBe(1);
    await patch('DONE');
    expect(
      json<{ progress: number }>(await a.call('GET', '/api/v1/referent/dashboard')).progress,
    ).toBe(33);
  });

  it('dépendances : tâche bloquée tant que le prérequis n’est pas terminé ; prérequis inaccessible compté sans nom', async () => {
    const pre = id(await def(rootB, { title: 'Étape confidentielle B' }));
    const mid = id(await def(rootA, { title: 'Étape A', prerequisiteIds: [pre] }));
    await def(childA, { title: 'Étape finale', prerequisiteIds: [mid] });
    await activate();
    const a = await enter(alice);
    const b = await enter(bob);
    const listA = async () =>
      json<{
        tasks: {
          id: string;
          title: string;
          hiddenBlockers: number;
          blockedBy: { title: string }[];
        }[];
      }>(await a.call('GET', '/api/v1/referent/tasks'));
    const tasksA = await listA();
    const stepA = tasksA.tasks.find((t) => t.title === 'Étape A')!;
    const final = tasksA.tasks.find((t) => t.title === 'Étape finale')!;
    expect(stepA).toMatchObject({ hiddenBlockers: 1, blockedBy: [] });
    expect(JSON.stringify(tasksA)).not.toContain('confidentielle');
    expect(final.blockedBy.map((x) => x.title)).toEqual(['Étape A']);
    const move = (task: string, status: string, who = a) =>
      who.call('PATCH', `/api/v1/referent/tasks/${task}/status`, { status });
    expect((await move(stepA.id, 'IN_PROGRESS')).json().code).toBe('blocked_by_dependency');
    expect((await move(stepA.id, 'WAITING')).statusCode).toBe(200);
    const preInst = json<{ tasks: { id: string }[] }>(await b.call('GET', '/api/v1/referent/tasks'))
      .tasks[0]!;
    // « Sans suite » ne satisfait pas un prérequis.
    await move(preInst.id, 'DROPPED', b);
    expect((await move(stepA.id, 'IN_PROGRESS')).statusCode).toBe(409);
    await move(preInst.id, 'DONE', b);
    expect((await move(stepA.id, 'DONE')).statusCode).toBe(200);
    const after = await listA();
    expect(after.tasks.find((t) => t.title === 'Étape finale')?.blockedBy).toEqual([]);
  });

  it('accès transversal refusé : tâches, commentaires et créations hors des droits', async () => {
    await def(rootB, { title: 'Tâche de B' });
    await activate();
    const a = await enter(alice);
    const b = await enter(bob);
    const bId = json<{ tasks: { id: string }[] }>(await b.call('GET', '/api/v1/referent/tasks'))
      .tasks[0]!.id;
    const attempts: [string, string, object | undefined][] = [
      ['GET', `/api/v1/referent/tasks/${bId}`, undefined],
      ['PATCH', `/api/v1/referent/tasks/${bId}/status`, { status: 'DONE' }],
      ['POST', `/api/v1/referent/tasks/${bId}/comments`, { comment: 'x' }],
      ['POST', `/api/v1/referent/folders/${rootB}/tasks`, { title: 'x' }],
      ['GET', '/api/v1/referent/tasks/inconnu', undefined],
    ];
    for (const [method, url, body] of attempts) {
      const res = await a.call(method as 'GET', url, body);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
    expect(await db.taskEvent.count()).toBe(0);
    expect(json<{ tasks: unknown[] }>(await a.call('GET', '/api/v1/referent/tasks')).tasks).toEqual(
      [],
    );
  });

  it('trop de tâches complémentaires dans un dossier : refusé', async () => {
    await activate();
    const a = await enter(alice);
    const act = await db.activation.findFirstOrThrow();
    await db.taskInstance.createMany({
      data: Array.from({ length: 200 }, (_, i) => ({
        activationId: act.id,
        folderId: rootA,
        title: `t${i}`,
      })),
    });
    const res = await a.call('POST', `/api/v1/referent/folders/${rootA}/tasks`, {
      title: 'une de trop',
    });
    expect(res.json().code).toBe('too_many_tasks');
  });

  it('les tâches d’une activation précédente ne sont plus accessibles', async () => {
    await def(rootA, { title: 'Ancienne' });
    await activate();
    const a = await enter(alice);
    const old = json<{ tasks: { id: string }[] }>(await a.call('GET', '/api/v1/referent/tasks'))
      .tasks[0]!.id;
    await admin.call('POST', '/api/v1/continuity/takeover');
    expect((await a.call('GET', `/api/v1/referent/tasks/${old}`)).statusCode).toBe(401);
  });

  it('prérequis réalisé hors activation (tâche ajoutée après) : aucun blocage fantôme', async () => {
    const pre = id(await def(rootA, { title: 'Pré' }));
    await activate();
    const late = id(await def(rootA, { title: 'Tardive', prerequisiteIds: [pre] }));
    expect(late).toBeTruthy();
    const a = await enter(alice);
    const tasks = json<{ tasks: { title: string }[] }>(
      await a.call('GET', '/api/v1/referent/tasks'),
    );
    expect(tasks.tasks.map((t) => t.title)).toEqual(['Pré']);
  });
});

describe('isolation des simulations et destinataires réels', () => {
  it('une simulation n’envoie jamais de vrai lien ni de message aux personnes de confiance', async () => {
    await db.testAddress.create({
      data: { email: 'boite-test@exemple.test', verifiedAt: new Date() },
    });
    await activate();
    const real = { a: tokenFor('alice@exemple.test'), b: tokenFor('bob@exemple.test') };
    courier.sent.length = 0;
    const sim = json<{ id: string }>(
      await admin.call('POST', '/api/v1/simulations', { nDays: 5, xDays: 2 }),
    );
    for (let i = 0; i < 4; i++)
      await admin.call('POST', `/api/v1/simulations/${sim.id}/advance`, { toNextDeadline: true });
    expect(courier.sent.length).toBeGreaterThan(0);
    for (const m of courier.sent) {
      expect(m.to).toBe('boite-test@exemple.test');
      expect(m.text).not.toContain(real.a);
      expect(m.text).not.toContain(real.b);
      expect(m.text).not.toMatch(/\/acces#t=/);
    }
    expect(courier.sent.some((m) => m.text.includes('/simulation/acces#exemple-fictif'))).toBe(
      true,
    );
  });

  it('un jeton de lien n’ouvre aucune confirmation de plan', async () => {
    await activate();
    const token = tokenFor('alice@exemple.test');
    for (const url of ['/api/v1/confirmation', '/api/v1/simulation-confirmation']) {
      const res = await referentClient(app).call('POST', url, { token });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
    }
  });

  it('toutes les adresses de personnes de confiance comptent comme destinataires réels', async () => {
    expect((await shared.directory.known()).sort()).toEqual([
      'alice@exemple.test',
      'bob@exemple.test',
    ]);
    expect(await shared.directory.accessToken('absente@exemple.test')).toBeNull();
    expect(await shared.directory.accessToken('ALICE@exemple.test')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const email = await db.trustedEmail.findFirstOrThrow({ where: { trustedUserId: bob.id } });
    await db.accessLink.update({
      where: { trustedEmailId: email.id },
      data: { revokedAt: new Date() },
    });
    expect(await shared.directory.accessToken('bob@exemple.test')).toBeNull();
    expect((await shared.directory.addresses()).map((a) => a.email)).toEqual([
      'alice@exemple.test',
    ]);
  });
});

describe('cas limites des sessions et des adresses', () => {
  it('le prénom par défaut est le premier mot du nom affiché', async () => {
    const u = json<{ id: string }>(
      await admin.call('POST', '/api/v1/trusted-users', { displayName: '  Camille  Dupont ' }),
    );
    const d = json<{ firstName: string }>(await admin.call('GET', `/api/v1/trusted-users/${u.id}`));
    expect(d.firstName).toBe('Camille');
  });

  it('l’agent utilisateur est conservé (tronqué) ; un lien révoqué en base coupe la session', async () => {
    await activate();
    const c = referentClient(app);
    await c.call(
      'POST',
      '/api/v1/referent/exchange',
      { token: tokenFor('alice@exemple.test') },
      {
        'user-agent': 'x'.repeat(400),
      },
    );
    const row = await db.referentSession.findFirstOrThrow();
    expect(row.userAgent).toHaveLength(300);
    await db.accessLink.updateMany({ data: { revokedAt: new Date() } });
    expect((await c.call('GET', '/api/v1/referent/session')).statusCode).toBe(401);
  });

  it('le code à usage unique exige un transport e-mail ; l’ajout d’adresse aussi', async () => {
    await activate();
    const a = await enter(alice);
    courier.enabled = false;
    expect(
      (await a.call('POST', '/api/v1/referent/otp/request', { action: 'export' })).json().code,
    ).toBe('mail_disabled');
    expect(
      (
        await admin.call('POST', `/api/v1/trusted-users/${alice.id}/emails`, {
          email: 'z@exemple.test',
        })
      ).json().code,
    ).toBe('mail_disabled');
  });

  it('profil : nom, libellé vide ramené à aucun ; dernière utilisation du lien visible', async () => {
    await activate();
    await enter(alice);
    const d = json<{ emails: { lastUsedAt: string | null }[] }>(
      await admin.call('GET', `/api/v1/trusted-users/${alice.id}`),
    );
    expect(d.emails[0]?.lastUsedAt).not.toBeNull();
    await admin.call('POST', `/api/v1/trusted-users/${bob.id}/emails`, {
      email: 'nv2@exemple.test',
    });
    const bd = json<{ emails: { link: string; lastUsedAt: string | null }[] }>(
      await admin.call('GET', `/api/v1/trusted-users/${bob.id}`),
    );
    expect(bd.emails.map((e) => [e.link, e.lastUsedAt])).toContainEqual(['none', null]);
    const up = await admin.call('PATCH', `/api/v1/trusted-users/${alice.id}`, {
      displayName: ' Alice B. ',
      firstName: ' Alix ',
      label: '  ',
      phone: '  ',
      shareContact: false,
    });
    expect(up.json()).toMatchObject({
      displayName: 'Alice B.',
      firstName: 'Alix',
      label: null,
      phone: null,
    });
  });
});
