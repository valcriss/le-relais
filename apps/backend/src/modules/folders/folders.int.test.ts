import { TEMPLATES, type FolderDetail } from '@relais/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type Client,
  type FakeClock,
  type SeededOwner,
  db,
  loginFull,
  makeApp,
  resetDb,
  seedOwner,
  totpNow,
  client,
} from '../../../test/helpers.js';

let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;

beforeEach(async () => {
  await resetDb();
  ({ app, clock } = await makeApp());
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
});
afterAll(() => db.$disconnect());

const create = async (body: object, c: Client = admin) => c.call('POST', '/api/v1/folders', body);
const folder = async (name: string, parentId?: string, extra: object = {}) => {
  const res = await create({ template: 'generic', name, parentId: parentId ?? null, ...extra });
  expect(res.statusCode).toBe(201);
  return res.json() as FolderDetail;
};

describe('accès sans session ou sans droit (refus par défaut)', () => {
  const routes: [string, string][] = [
    ['GET', '/api/v1/folders'],
    ['POST', '/api/v1/folders'],
    ['GET', '/api/v1/templates'],
    ['GET', '/api/v1/folders/x'],
    ['PATCH', '/api/v1/folders/x'],
    ['DELETE', '/api/v1/folders/x'],
    ['POST', '/api/v1/folders/x/move'],
    ['POST', '/api/v1/folders/x/move-preview'],
    ['GET', '/api/v1/trusted-users'],
    ['POST', '/api/v1/trusted-users'],
    ['DELETE', '/api/v1/trusted-users/x'],
    ['GET', '/api/v1/roots/x/grants'],
    ['PUT', '/api/v1/roots/x/grants'],
    ['GET', '/api/v1/admin/preview/x'],
    ['GET', '/api/v1/contacts'],
    ['POST', '/api/v1/contacts'],
    ['PATCH', '/api/v1/contacts/x'],
    ['DELETE', '/api/v1/contacts/x'],
    ['GET', '/api/v1/folders/x/contacts'],
    ['PUT', '/api/v1/folders/x/contacts/y'],
    ['DELETE', '/api/v1/folders/x/contacts/y'],
    ['GET', '/api/v1/folders/x/procedures'],
    ['POST', '/api/v1/folders/x/procedures'],
    ['PATCH', '/api/v1/procedures/x'],
    ['DELETE', '/api/v1/procedures/x'],
    ['GET', '/api/v1/folders/x/documents'],
    ['POST', '/api/v1/folders/x/documents'],
    ['PATCH', '/api/v1/documents/x'],
    ['DELETE', '/api/v1/documents/x'],
    ['GET', '/api/v1/documents/x/content'],
  ];
  it.each(routes)('%s %s sans session : 401', async (method, url) => {
    const body = ['POST', 'PUT', 'PATCH'].includes(method) ? validBodyFor(url) : undefined;
    const res = await client(app).call(method as 'GET', url, body);
    expect(res.statusCode).toBe(401);
  });

  it('une session intermédiaire (mot de passe seul) est refusée', async () => {
    const c = client(app);
    await c.call('POST', '/api/v1/auth/login', {
      email: 'proprietaire@exemple.test',
      password: 'un mot de passe de test solide',
    });
    expect((await c.call('GET', '/api/v1/folders')).statusCode).toBe(403);
  });

  it('une mutation sans jeton CSRF est refusée', async () => {
    const res = await admin.call(
      'POST',
      '/api/v1/folders',
      { template: 'generic', name: 'A' },
      {
        'x-csrf-token': 'faux',
      },
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('csrf_invalid');
  });
});

/** Corps syntaxiquement valides : la validation ne doit pas masquer le refus d'authentification. */
function validBodyFor(url: string): object {
  if (url.endsWith('/folders') || url.endsWith('/documents'))
    return { template: 'generic', name: 'A' };
  if (url.endsWith('/move') || url.endsWith('/move-preview')) return { parentId: null };
  if (url.endsWith('/grants')) return { trustedUserIds: [] };
  if (url.includes('/folders/') && url.includes('/contacts/')) return {};
  if (url.endsWith('/contacts')) return { name: 'A' };
  if (url.endsWith('/trusted-users')) return { displayName: 'A' };
  if (url.endsWith('/procedures')) return { kind: 'install', title: 'A', body: 'B' };
  if (url.startsWith('/api/v1/procedures/')) return { title: 'A' };
  if (url.startsWith('/api/v1/contacts/')) return { name: 'A' };
  if (url.startsWith('/api/v1/documents/')) return { name: 'A' };
  return { version: 1 };
}

describe('templates', () => {
  it('expose les dix templates intégrés', async () => {
    const res = await admin.call('GET', '/api/v1/templates');
    expect(res.json().templates).toHaveLength(10);
  });

  it.each(TEMPLATES.map((t) => [t.id]))('crée un dossier de template %s', async (template) => {
    const res = await create({ template, name: `Dossier ${template}` });
    expect(res.statusCode).toBe(201);
    const f = res.json() as FolderDetail;
    expect(f.template).toBe(template);
    expect(f.icon).toBe(TEMPLATES.find((t) => t.id === template)!.icon);
    expect(f.rootId).toBe(f.id);
    expect(f.path).toEqual([{ id: f.id, name: `Dossier ${template}` }]);
  });

  it('valide et normalise les champs spécifiques au template', async () => {
    const f = await folder('Contrat', undefined, {
      template: 'contract',
      config: {
        provider: ' Opérateur ',
        amountCents: 1990,
        currency: 'EUR',
        dueDate: '2027-01-31',
      },
    });
    expect(f.config).toEqual({
      provider: 'Opérateur',
      amountCents: 1990,
      currency: 'EUR',
      dueDate: '2027-01-31',
    });
  });

  it.each([
    ['champ inconnu', { template: 'generic', config: { autre: 'x' } }],
    ['type invalide', { template: 'contract', config: { amountCents: 'cher' } }],
    ['date impossible', { template: 'domain', config: { expiresAt: '2027-02-30' } }],
    ['liste invalide', { template: 'server', config: { resources: [{ name: 'a', kind: 'x' }] } }],
    ['url non http', { template: 'application', config: { url: 'javascript:alert(1)' } }],
  ])('refuse une configuration invalide : %s', async (_n, extra) => {
    const res = await create({ name: 'X', ...extra });
    expect(res.statusCode).toBe(422);
    expect(await db.folder.count()).toBe(0);
  });

  it('refuse un template inconnu et un corps avec champ supplémentaire', async () => {
    expect((await create({ template: 'inconnu', name: 'X' })).statusCode).toBe(422);
    expect((await create({ template: 'generic', name: 'X', rootId: 'a' })).statusCode).toBe(422);
  });

  it('le template est immuable : API, schéma et base de données', async () => {
    const f = await folder('A');
    const res = await admin.call('PATCH', `/api/v1/folders/${f.id}`, {
      version: 1,
      template: 'server',
    });
    expect(res.statusCode).toBe(422);
    await expect(
      db.folder.update({ where: { id: f.id }, data: { template: 'server' } }),
    ).rejects.toThrow(/immuable/);
  });
});

describe('arbre', () => {
  it('crée racines et sous-dossiers, calcule chemin, racine et nombre d’enfants', async () => {
    const root = await folder('Racine');
    const child = await folder('Enfant', root.id);
    const leaf = await folder('Feuille', child.id);
    expect(leaf.rootId).toBe(root.id);
    expect(leaf.path.map((p) => p.name)).toEqual(['Racine', 'Enfant', 'Feuille']);
    expect((await admin.call('GET', `/api/v1/folders/${root.id}`)).json().childCount).toBe(1);
    const list = (await admin.call('GET', '/api/v1/folders')).json().folders;
    expect(list.map((f: { name: string }) => f.name)).toEqual(['Racine', 'Enfant', 'Feuille']);
  });

  it('numérote les frères dans l’ordre de création', async () => {
    const a = await folder('A');
    const b = await folder('B');
    expect([a.position, b.position]).toEqual([0, 1]);
  });

  it('refuse un parent inconnu (404) et une profondeur excessive (409)', async () => {
    expect((await create({ template: 'generic', name: 'X', parentId: 'inconnu' })).statusCode).toBe(
      404,
    );
    let parent = (await folder('N0')).id;
    for (let i = 1; i < 20; i++) parent = (await folder(`N${i}`, parent)).id;
    const res = await create({ template: 'generic', name: 'Trop profond', parentId: parent });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('max_depth');
  });

  it('recherche par nom (insensible à la casse, jokers SQL neutralisés)', async () => {
    await folder('Serveur Web');
    await folder('100% prêt');
    await folder('Autre');
    const q = async (s: string) =>
      (await admin.call('GET', `/api/v1/folders?search=${encodeURIComponent(s)}`)).json().folders;
    expect(await q('serveur')).toHaveLength(1);
    expect(await q('%')).toHaveLength(1);
    expect(await q('_')).toHaveLength(0);
  });

  it('pagine côté serveur', async () => {
    for (const n of ['A', 'B', 'C']) await folder(n);
    const page = (await admin.call('GET', '/api/v1/folders?limit=2&offset=1')).json().folders;
    expect(page.map((f: { name: string }) => f.name)).toEqual(['B', 'C']);
    expect((await admin.call('GET', '/api/v1/folders?limit=0')).statusCode).toBe(422);
  });

  it('retourne 404 pour un dossier inexistant', async () => {
    expect((await admin.call('GET', '/api/v1/folders/inconnu')).statusCode).toBe(404);
  });
});

describe('modification et suppression', () => {
  it('met à jour les champs, incrémente la version, refuse une version périmée (409)', async () => {
    const f = await folder('Ancien');
    const res = await admin.call('PATCH', `/api/v1/folders/${f.id}`, {
      version: f.version,
      name: ' Nouveau ',
      description: 'd',
      icon: 'star',
      instructions: '# Consignes',
      priority: 'critical',
      lastVerifiedAt: '2026-12-01T10:00:00.000Z',
      bitwardenRefs: ['ref-1'],
      config: { organisation: 'Org' },
    });
    expect(res.statusCode).toBe(200);
    const u = res.json() as FolderDetail;
    expect(u).toMatchObject({
      name: 'Nouveau',
      description: 'd',
      icon: 'star',
      instructions: '# Consignes',
      priority: 'critical',
      lastVerifiedAt: '2026-12-01T10:00:00.000Z',
      bitwardenRefs: ['ref-1'],
      config: { organisation: 'Org' },
      version: 2,
      template: 'generic',
    });
    const stale = await admin.call('PATCH', `/api/v1/folders/${f.id}`, { version: 1, name: 'Z' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe('version_conflict');
    const cleared = await admin.call('PATCH', `/api/v1/folders/${f.id}`, {
      version: 2,
      lastVerifiedAt: null,
    });
    expect(cleared.json().lastVerifiedAt).toBeNull();
  });

  it('refuse une configuration invalide pour le template existant, et un dossier absent', async () => {
    const f = await folder('A');
    expect(
      (await admin.call('PATCH', `/api/v1/folders/${f.id}`, { version: 1, config: { url: 'x' } }))
        .statusCode,
    ).toBe(422);
    expect((await admin.call('PATCH', '/api/v1/folders/inconnu', { version: 1 })).statusCode).toBe(
      404,
    );
  });

  it('deux modifications concurrentes de même version : une seule réussit', async () => {
    const f = await folder('A');
    const results = await Promise.all(
      ['B', 'C'].map((name) =>
        admin.call('PATCH', `/api/v1/folders/${f.id}`, { version: 1, name }),
      ),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  it('supprime un dossier feuille après réauthentification récente ; refuse s’il a des enfants', async () => {
    const root = await folder('R');
    const child = await folder('E', root.id);
    expect((await admin.call('DELETE', `/api/v1/folders/${root.id}`)).statusCode).toBe(409);
    clock.advance(11 * 60_000);
    const denied = await admin.call('DELETE', `/api/v1/folders/${child.id}`);
    expect(denied.statusCode).toBe(403);
    expect(denied.json().code).toBe('reauth_required');
    clock.advance(30_000);
    await admin.call('POST', '/api/v1/auth/step-up', { code: totpNow(owner.totpSecret, clock) });
    expect((await admin.call('DELETE', `/api/v1/folders/${child.id}`)).statusCode).toBe(204);
    expect((await admin.call('DELETE', `/api/v1/folders/${child.id}`)).statusCode).toBe(404);
    expect(await db.folder.count()).toBe(1);
  });

  it('journalise les opérations sans données sensibles', async () => {
    const f = await folder('Audit', undefined, { instructions: 'secret-de-test' });
    await admin.call('PATCH', `/api/v1/folders/${f.id}`, { version: 1, name: 'B' });
    const events = await db.auditEvent.findMany({ where: { type: { startsWith: 'folder.' } } });
    expect(events.map((e) => e.type).sort()).toEqual(['folder.create', 'folder.update']);
    expect(JSON.stringify(events)).not.toContain('secret-de-test');
  });
});

describe('contacts', () => {
  const contact = async (body: object = { name: 'Alex Martin', emails: ['alex@exemple.test'] }) => {
    const res = await admin.call('POST', '/api/v1/contacts', body);
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string };
  };

  it('CRUD d’annuaire et associations plusieurs-à-plusieurs', async () => {
    const f1 = await folder('A');
    const f2 = await folder('B');
    const c = await contact({
      name: 'Alex',
      company: 'Hébergeur',
      role: 'Support',
      phone: '0102030405',
    });
    const upd = await admin.call('PATCH', `/api/v1/contacts/${c.id}`, {
      notes: 'Joignable le matin',
    });
    expect(upd.json()).toMatchObject({ name: 'Alex', notes: 'Joignable le matin' });
    for (const f of [f1, f2]) {
      const put = await admin.call('PUT', `/api/v1/folders/${f.id}/contacts/${c.id}`, {
        role: 'Urgence',
        priority: 1,
        circumstances: 'Panne totale',
      });
      expect(put.statusCode).toBe(204);
    }
    await admin.call('PUT', `/api/v1/folders/${f1.id}/contacts/${c.id}`, { priority: 2 });
    const links = (await admin.call('GET', `/api/v1/folders/${f1.id}/contacts`)).json().contacts;
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ priority: 2, role: 'Urgence', circumstances: 'Panne totale' });
    expect((await admin.call('GET', '/api/v1/contacts')).json().contacts).toHaveLength(1);
    expect(
      (await admin.call('DELETE', `/api/v1/folders/${f1.id}/contacts/${c.id}`)).statusCode,
    ).toBe(204);
    expect(
      (await admin.call('DELETE', `/api/v1/folders/${f1.id}/contacts/${c.id}`)).statusCode,
    ).toBe(404);
    expect((await admin.call('DELETE', `/api/v1/contacts/${c.id}`)).statusCode).toBe(204);
    expect((await admin.call('GET', `/api/v1/folders/${f2.id}/contacts`)).json().contacts).toEqual(
      [],
    );
  });

  it('met à jour tous les champs d’un contact', async () => {
    const c = await contact();
    const res = await admin.call('PATCH', `/api/v1/contacts/${c.id}`, {
      name: ' Alex B ',
      company: 'Soc',
      role: 'Admin',
      emails: ['a@exemple.test', 'b@exemple.test'],
      phone: '0600000000',
      address: '1 rue Exemple',
      notes: 'n',
    });
    expect(res.json()).toMatchObject({
      name: 'Alex B',
      company: 'Soc',
      role: 'Admin',
      emails: ['a@exemple.test', 'b@exemple.test'],
      phone: '0600000000',
      address: '1 rue Exemple',
      notes: 'n',
    });
  });

  it('refuse les entrées invalides et les ressources absentes', async () => {
    const f = await folder('A');
    expect(
      (await admin.call('POST', '/api/v1/contacts', { name: 'A', emails: ['pas-un-email'] }))
        .statusCode,
    ).toBe(422);
    expect((await admin.call('PATCH', '/api/v1/contacts/inconnu', { name: 'A' })).statusCode).toBe(
      404,
    );
    expect((await admin.call('DELETE', '/api/v1/contacts/inconnu')).statusCode).toBe(404);
    expect(
      (await admin.call('PUT', `/api/v1/folders/${f.id}/contacts/inconnu`, {})).statusCode,
    ).toBe(404);
    expect(
      (await admin.call('PUT', `/api/v1/folders/inconnu/contacts/inconnu`, {})).statusCode,
    ).toBe(404);
    expect((await admin.call('GET', '/api/v1/folders/inconnu/contacts')).statusCode).toBe(404);
  });
});

describe('procédures', () => {
  it('CRUD de procédures Markdown avec dates de vérification', async () => {
    const f = await folder('A');
    const res = await admin.call('POST', `/api/v1/folders/${f.id}/procedures`, {
      kind: 'restore',
      title: ' Restauration ',
      body: '1. Arrêter\n2. Restaurer',
      lastVerifiedAt: '2026-12-01T00:00:00.000Z',
    });
    expect(res.statusCode).toBe(201);
    const p = res.json();
    expect(p).toMatchObject({ title: 'Restauration', kind: 'restore', folderId: f.id });
    const upd = await admin.call('PATCH', `/api/v1/procedures/${p.id}`, {
      kind: 'install',
      title: 'Installation',
      body: 'x',
      lastVerifiedAt: null,
    });
    expect(upd.json()).toMatchObject({
      kind: 'install',
      title: 'Installation',
      lastVerifiedAt: null,
    });
    expect(
      (await admin.call('PATCH', `/api/v1/procedures/${p.id}`, { body: 'y' })).json().body,
    ).toBe('y');
    expect(
      (
        await admin.call('PATCH', `/api/v1/procedures/${p.id}`, {
          lastVerifiedAt: '2026-12-02T00:00:00.000Z',
        })
      ).json().lastVerifiedAt,
    ).toBe('2026-12-02T00:00:00.000Z');
    expect(
      (await admin.call('GET', `/api/v1/folders/${f.id}/procedures`)).json().procedures,
    ).toHaveLength(1);
    expect((await admin.call('DELETE', `/api/v1/procedures/${p.id}`)).statusCode).toBe(204);
    expect((await admin.call('DELETE', `/api/v1/procedures/${p.id}`)).statusCode).toBe(404);
    expect(
      (await admin.call('PATCH', `/api/v1/procedures/${p.id}`, { title: 'x' })).statusCode,
    ).toBe(404);
  });

  it('refuse un dossier absent, un type inconnu et une mise à jour vide', async () => {
    const f = await folder('A');
    const body = { kind: 'install', title: 'T', body: 'B' };
    expect((await admin.call('POST', '/api/v1/folders/inconnu/procedures', body)).statusCode).toBe(
      404,
    );
    expect(
      (await admin.call('POST', `/api/v1/folders/${f.id}/procedures`, { ...body, kind: 'x' }))
        .statusCode,
    ).toBe(422);
    expect((await admin.call('PATCH', '/api/v1/procedures/x', {})).statusCode).toBe(422);
    expect((await admin.call('GET', '/api/v1/folders/inconnu/procedures')).statusCode).toBe(404);
  });
});
