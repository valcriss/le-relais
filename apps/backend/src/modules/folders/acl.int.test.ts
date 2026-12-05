import type { FolderDetail, MovePreview, TrustedUserSummary } from '@relais/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type Client,
  type FakeClock,
  db,
  keyring,
  loginFull,
  makeApp,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';
import { AuditService } from '../identity/application/audit.service.js';
import { AccessService, OWNER, type Subject } from './application/access.service.js';
import { ContactService } from './application/contact.service.js';
import { DocumentService } from './application/document.service.js';
import { FolderService } from './application/folder.service.js';
import { ProcedureService } from './application/procedure.service.js';
import { FileStore } from './infrastructure/file-store.js';
import { config } from '../../../test/helpers.js';

let app: FastifyInstance;
let clock: FakeClock;
let admin: Client;

const access = new AccessService(db);
const audit = new AuditService(db, { now: () => new Date() });
const files = new FileStore(config.storageDir, keyring);
const folders = new FolderService(db, { now: () => new Date() }, access, audit, files);
const contacts = new ContactService(db, access, audit);
const procedures = new ProcedureService(db, access, audit);
const documents = new DocumentService(db, access, audit, files, 1024 * 1024);

beforeEach(async () => {
  await resetDb();
  ({ app, clock } = await makeApp());
  admin = await loginFull(app, await seedOwner(), clock);
});
afterAll(() => db.$disconnect());

const mk = async (name: string, parentId: string | null = null) => {
  const res = await admin.call('POST', '/api/v1/folders', { template: 'generic', name, parentId });
  expect(res.statusCode).toBe(201);
  return (res.json() as FolderDetail).id;
};
const person = async (displayName: string) => {
  const res = await admin.call('POST', '/api/v1/trusted-users', { displayName });
  expect(res.statusCode).toBe(201);
  return (res.json() as TrustedUserSummary).id;
};
const grant = async (rootId: string, ...ids: string[]) =>
  admin.call('PUT', `/api/v1/roots/${rootId}/grants`, { trustedUserIds: ids });
const as = (trustedUserId: string): Subject => ({ kind: 'trusted', trustedUserId });
const names = async (s: Subject, search?: string) =>
  (await access.listFolders(s, search ? { search } : {})).map((f) => f.name);
const move = (id: string, body: object) => admin.call('POST', `/api/v1/folders/${id}/move`, body);
const preview = async (id: string, parentId: string | null) =>
  (
    await admin.call('POST', `/api/v1/folders/${id}/move-preview`, { parentId })
  ).json() as MovePreview;

describe('ACL de racine : attribution', () => {
  it('attribue, relit, remplace et dédoublonne les droits d’une racine', async () => {
    const root = await mk('Racine');
    const [a, b] = [await person('Alice'), await person('Bruno')];
    const res = await grant(root, a, a, b);
    expect(res.statusCode).toBe(200);
    expect([...res.json().trustedUserIds].sort()).toEqual([a, b].sort());
    expect((await grant(root, b)).json().trustedUserIds).toEqual([b]);
    expect((await admin.call('GET', `/api/v1/roots/${root}/grants`)).json().trustedUserIds).toEqual(
      [b],
    );
    expect((await grant(root)).json().trustedUserIds).toEqual([]);
    const events = await db.auditEvent.findMany({ where: { type: 'acl.update' } });
    expect(events).toHaveLength(3);
  });

  it('refuse un droit sur un sous-dossier (aucun droit propre à un enfant)', async () => {
    const root = await mk('Racine');
    const child = await mk('Enfant', root);
    const a = await person('Alice');
    const res = await grant(child, a);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('not_a_root');
    expect((await admin.call('GET', `/api/v1/roots/${child}/grants`)).statusCode).toBe(409);
    expect(await db.rootGrant.count()).toBe(0);
  });

  it('refuse une racine absente (404) et une personne inconnue (422)', async () => {
    const root = await mk('Racine');
    expect((await grant('inconnu')).statusCode).toBe(404);
    expect((await admin.call('GET', '/api/v1/roots/inconnu/grants')).statusCode).toBe(404);
    expect((await grant(root, 'inconnu')).statusCode).toBe(422);
  });

  it('exige une réauthentification récente pour modifier les droits', async () => {
    const root = await mk('Racine');
    clock.advance(11 * 60_000);
    const res = await grant(root);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('reauth_required');
  });

  it('supprimer une personne de confiance supprime ses droits', async () => {
    const root = await mk('Racine');
    const a = await person('Alice');
    await grant(root, a);
    expect((await admin.call('DELETE', `/api/v1/trusted-users/${a}`)).statusCode).toBe(204);
    expect(await db.rootGrant.count()).toBe(0);
    expect((await admin.call('DELETE', `/api/v1/trusted-users/${a}`)).statusCode).toBe(404);
    expect((await admin.call('GET', '/api/v1/trusted-users')).json().trustedUsers).toEqual([]);
  });

  it('liste les personnes avec libellé sans en tirer de droit', async () => {
    await admin.call('POST', '/api/v1/trusted-users', { displayName: 'Zoé', label: 'Conjoint' });
    const u = (await admin.call('GET', '/api/v1/trusted-users')).json().trustedUsers;
    expect(u).toMatchObject([{ displayName: 'Zoé', label: 'Conjoint' }]);
    expect(await names(as(u[0].id))).toEqual([]);
  });
});

describe('ACL de racine : lecture (héritage intégral, refus par défaut)', () => {
  it('une personne voit sa racine et tous les descendants, présents et futurs, rien d’autre', async () => {
    const r1 = await mk('Racine 1');
    const c1 = await mk('Enfant 1', r1);
    const r2 = await mk('Racine 2');
    await mk('Enfant 2', r2);
    const a = await person('Alice');
    await grant(r1, a);
    expect(await names(as(a))).toEqual(['Racine 1', 'Enfant 1']);
    await mk('Petit-enfant futur', c1);
    expect(await names(as(a))).toEqual(['Racine 1', 'Enfant 1', 'Petit-enfant futur']);
    expect(await names(OWNER)).toHaveLength(5);
    expect((await access.visibleFolderIds(a)).length).toBe(3);
  });

  it('refus par défaut : sans droit, personne ne voit rien ; dossier inexistant refusé', async () => {
    const r = await mk('Racine');
    const a = await person('Alice');
    expect(await names(as(a))).toEqual([]);
    expect(await access.canRead(as(a), r)).toBe(false);
    expect(await access.canRead(OWNER, 'inconnu')).toBe(false);
    expect(await access.canRead(as(a), 'inconnu')).toBe(false);
    expect(await access.rootOf('inconnu')).toBeNull();
    expect(await access.canRead(OWNER, r)).toBe(true);
  });

  it('accès direct par identifiant : un dossier interdit est indiscernable d’un dossier absent', async () => {
    const r1 = await mk('Racine autorisée');
    const r2 = await mk('Racine secrète');
    const child = await mk('Enfant secret', r2);
    const a = await person('Alice');
    await grant(r1, a);
    for (const id of [r2, child, 'inconnu']) {
      await expect(folders.get(as(a), id)).rejects.toMatchObject({ status: 404 });
      await expect(contacts.forFolder(as(a), id)).rejects.toMatchObject({ status: 404 });
      await expect(procedures.list(as(a), id)).rejects.toMatchObject({ status: 404 });
      await expect(documents.list(as(a), id)).rejects.toMatchObject({ status: 404 });
    }
    expect((await folders.get(as(a), r1)).name).toBe('Racine autorisée');
  });

  it('la recherche et les listes ne divulguent aucun nom interdit', async () => {
    const r1 = await mk('Serveur public');
    const r2 = await mk('Serveur secret');
    await mk('Serveur enfant secret', r2);
    const a = await person('Alice');
    await grant(r1, a);
    expect(await names(as(a), 'serveur')).toEqual(['Serveur public']);
    expect(await names(as(a), 'secret')).toEqual([]);
    expect(await folders.list(as(a), { limit: 1, offset: 0 })).toHaveLength(1);
    expect(await folders.list(as(a), { limit: 1, offset: 5 })).toEqual([]);
    expect(await access.listFolders(as(a), { limit: 99999, offset: -3 })).toHaveLength(1);
  });

  it('contacts, procédures et documents : exposés par les seuls dossiers autorisés', async () => {
    const r1 = await mk('A');
    const r2 = await mk('B');
    const a = await person('Alice');
    await grant(r1, a);
    const c = (await admin.call('POST', '/api/v1/contacts', { name: 'Contact partagé' })).json();
    const other = (await admin.call('POST', '/api/v1/contacts', { name: 'Contact privé' })).json();
    await admin.call('PUT', `/api/v1/folders/${r1}/contacts/${c.id}`, {});
    await admin.call('PUT', `/api/v1/folders/${r2}/contacts/${c.id}`, {});
    await admin.call('PUT', `/api/v1/folders/${r2}/contacts/${other.id}`, {});
    const seen = await contacts.forFolder(as(a), r1);
    expect(seen.map((l) => l.contact.name)).toEqual(['Contact partagé']);
    await expect(contacts.forFolder(as(a), r2)).rejects.toMatchObject({ status: 404 });
    await admin.call('POST', `/api/v1/folders/${r1}/procedures`, {
      kind: 'admin',
      title: 'P',
      body: 'b',
    });
    expect(await procedures.list(as(a), r1)).toHaveLength(1);
    expect(await documents.list(as(a), r1)).toEqual([]);
  });

  it('aperçu exact en lecture seule pour une personne (route d’administration)', async () => {
    const r1 = await mk('Visible');
    await mk('Invisible');
    const a = await person('Alice');
    await grant(r1, a);
    const res = await admin.call('GET', `/api/v1/admin/preview/${a}`);
    expect(res.json().folders.map((f: { name: string }) => f.name)).toEqual(['Visible']);
    expect((await admin.call('GET', '/api/v1/admin/preview/inconnu')).statusCode).toBe(404);
  });

  it('un droit supprimé prend effet immédiatement', async () => {
    const r = await mk('Racine');
    const a = await person('Alice');
    await grant(r, a);
    expect(await access.canRead(as(a), r)).toBe(true);
    await grant(r);
    expect(await access.canRead(as(a), r)).toBe(false);
  });
});

describe('invariants en base de données (dernière ligne de défense)', () => {
  it('refuse une ACL sur un dossier non racine', async () => {
    const r = await mk('R');
    const c = await mk('C', r);
    const a = await person('Alice');
    await expect(
      db.rootGrant.create({ data: { trustedUserId: a, rootFolderId: c } }),
    ).rejects.toThrow(/n'est pas une racine|n''est pas une racine/);
  });

  it('refuse un cycle et un dossier parent de lui-même', async () => {
    const r = await mk('R');
    const c = await mk('C', r);
    await expect(db.folder.update({ where: { id: r }, data: { parentId: c } })).rejects.toThrow(
      /cycle/,
    );
    await expect(db.folder.update({ where: { id: r }, data: { parentId: r } })).rejects.toThrow(
      /cycle/,
    );
  });

  it('refuse de rendre descendant une racine qui porte encore des ACL', async () => {
    const r1 = await mk('R1');
    const r2 = await mk('R2');
    const a = await person('Alice');
    await grant(r1, a);
    await expect(db.folder.update({ where: { id: r1 }, data: { parentId: r2 } })).rejects.toThrow(
      /ACL/,
    );
  });
});

describe('déplacement', () => {
  it('réordonne parmi les frères et recompacte les positions', async () => {
    const r = await mk('R');
    const [a, b, c] = [await mk('A', r), await mk('B', r), await mk('C', r)];
    expect((await move(c, { parentId: r, index: 0 })).statusCode).toBe(200);
    const order = async () =>
      (await admin.call('GET', '/api/v1/folders'))
        .json()
        .folders.filter((f: { parentId: string | null }) => f.parentId === r)
        .map((f: { name: string }) => f.name);
    expect(await order()).toEqual(['C', 'A', 'B']);
    expect((await move(a, { parentId: r, index: 99 })).statusCode).toBe(200);
    expect(await order()).toEqual(['C', 'B', 'A']);
    expect((await move(b, { parentId: null })).statusCode).toBe(200);
    expect(await order()).toEqual(['C', 'A']);
    const pos = await db.folder.findMany({ where: { parentId: r }, orderBy: { position: 'asc' } });
    expect(pos.map((p) => p.position)).toEqual([0, 1]);
  });

  it('réordonner des racines entre elles ne change aucun droit', async () => {
    const r1 = await mk('R1');
    const r2 = await mk('R2');
    const u = await person('Alice');
    await grant(r1, u);
    const p = await preview(r1, null);
    expect(p).toMatchObject({ changes: [], removedGrants: [], requiresConfirmation: false });
    expect((await move(r2, { parentId: null, index: 0 })).statusCode).toBe(200);
    expect(await access.canRead(as(u), r1)).toBe(true);
    expect(await names(OWNER)).toEqual(['R2', 'R1']);
  });

  it('dans la même racine : aucun changement de droits, aucune confirmation', async () => {
    const r = await mk('R');
    const a = await mk('A', r);
    const b = await mk('B', r);
    const u = await person('Alice');
    await grant(r, u);
    const p = await preview(b, a);
    expect(p).toMatchObject({
      changes: [],
      removedGrants: [],
      requiresConfirmation: false,
      movedFolders: 1,
    });
    expect((await move(b, { parentId: a })).statusCode).toBe(200);
    expect(await access.canRead(as(u), b)).toBe(true);
  });

  it('entre deux racines : affiche gains et pertes, exige la confirmation, puis applique', async () => {
    const r1 = await mk('R1');
    const r2 = await mk('R2');
    const child = await mk('Enfant', r1);
    await mk('Petit', child);
    const [u1, u2] = [await person('Alice'), await person('Bruno')];
    await grant(r1, u1);
    await grant(r2, u2);
    await db.document.create({
      data: { folderId: child, name: 'a.txt', mimeType: 'text/plain', size: 1n, sha256: 'x' },
    });
    const p = await preview(child, r2);
    expect(p.movedFolders).toBe(2);
    expect(p.documents).toBe(1);
    expect(p.requiresConfirmation).toBe(true);
    expect(p.changes.map((c) => [c.displayName, c.before, c.after]).sort()).toEqual([
      ['Alice', true, false],
      ['Bruno', false, true],
    ]);
    const refused = await move(child, { parentId: r2 });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('confirmation_required');
    expect(await access.canRead(as(u1), child)).toBe(true);
    expect((await move(child, { parentId: r2, confirmLosses: true })).statusCode).toBe(200);
    expect(await access.canRead(as(u1), child)).toBe(false);
    expect(await access.canRead(as(u2), child)).toBe(true);
    const ev = await db.auditEvent.findFirst({ where: { type: 'folder.move' } });
    expect(ev?.metadata).toMatchObject({ accessChanges: 2, removedGrants: 0, toRoot: false });
  });

  it('une racine déplacée sous une autre perd ses ACL propres (après confirmation)', async () => {
    const r1 = await mk('R1');
    const r2 = await mk('R2');
    const [u1, u2] = [await person('Alice'), await person('Bruno')];
    await grant(r1, u1);
    await grant(r2, u2);
    const p = await preview(r1, r2);
    expect(p.removedGrants.map((g) => g.displayName)).toEqual(['Alice']);
    expect(p.requiresConfirmation).toBe(true);
    expect((await move(r1, { parentId: r2 })).statusCode).toBe(409);
    expect(await db.rootGrant.count({ where: { rootFolderId: r1 } })).toBe(1);
    expect((await move(r1, { parentId: r2, confirmLosses: true })).statusCode).toBe(200);
    expect(await db.rootGrant.count({ where: { rootFolderId: r1 } })).toBe(0);
    expect(await access.canRead(as(u1), r1)).toBe(false);
    expect(await access.canRead(as(u2), r1)).toBe(true);
  });

  it('une racine sans ACL déplacée sous une racine : seuls des gains éventuels, sans confirmation', async () => {
    const r1 = await mk('R1');
    const r2 = await mk('R2');
    const u2 = await person('Bruno');
    await grant(r2, u2);
    const p = await preview(r1, r2);
    expect(p.requiresConfirmation).toBe(false);
    expect(p.changes).toMatchObject([{ displayName: 'Bruno', before: false, after: true }]);
    expect((await move(r1, { parentId: r2 })).statusCode).toBe(200);
  });

  it('promotion d’un descendant en racine : aucune ACL implicite, perte confirmée', async () => {
    const r = await mk('R');
    const child = await mk('Enfant', r);
    const u = await person('Alice');
    await grant(r, u);
    const p = await preview(child, null);
    expect(p.changes).toMatchObject([{ displayName: 'Alice', before: true, after: false }]);
    expect(p.requiresConfirmation).toBe(true);
    expect((await move(child, { parentId: null })).statusCode).toBe(409);
    expect((await move(child, { parentId: null, confirmLosses: true })).statusCode).toBe(200);
    expect(await db.rootGrant.count({ where: { rootFolderId: child } })).toBe(0);
    expect(await access.canRead(as(u), child)).toBe(false);
    expect((await folders.get(OWNER, child)).rootId).toBe(child);
  });

  it('refuse un cycle et un déplacement dans soi-même (409), un dossier ou parent absent (404)', async () => {
    const r = await mk('R');
    const c = await mk('C', r);
    const g = await mk('G', c);
    for (const target of [g, c, r]) {
      const res = await move(r, { parentId: target });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('folder_cycle');
    }
    expect((await move('inconnu', { parentId: null })).statusCode).toBe(404);
    expect((await move(r, { parentId: 'inconnu' })).statusCode).toBe(404);
    expect(
      (await admin.call('POST', '/api/v1/folders/inconnu/move-preview', { parentId: null }))
        .statusCode,
    ).toBe(404);
  });

  it('refuse un déplacement qui dépasserait la profondeur maximale', async () => {
    let tip = await mk('N0');
    for (let i = 1; i < 19; i++) tip = await mk(`N${i}`, tip);
    const sub = await mk('S');
    await mk('S1', sub);
    const res = await move(sub, { parentId: tip });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('max_depth');
  });

  it('confirmer une perte de droits exige une réauthentification récente', async () => {
    const r1 = await mk('R1');
    const r2 = await mk('R2');
    const child = await mk('E', r1);
    const u = await person('Alice');
    await grant(r1, u);
    await mk('X', r2);
    clock.advance(11 * 60_000);
    const res = await move(child, { parentId: r2, confirmLosses: true });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('reauth_required');
    expect(await access.canRead(as(u), child)).toBe(true);
  });

  it('deux déplacements concurrents qui formeraient un cycle : un seul aboutit', async () => {
    const a = await mk('A');
    const b = await mk('B');
    const results = await Promise.all([
      move(a, { parentId: b, confirmLosses: true }),
      move(b, { parentId: a, confirmLosses: true }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const rows = await db.folder.findMany();
    expect(rows.filter((r) => r.parentId === null)).toHaveLength(1);
  });

  it('un nouveau descendant hérite des droits de la racine actuelle après déplacement', async () => {
    const r1 = await mk('R1');
    const r2 = await mk('R2');
    const sub = await mk('Sub', r1);
    const [u1, u2] = [await person('Alice'), await person('Bruno')];
    await grant(r1, u1);
    await grant(r2, u2);
    await move(sub, { parentId: r2, confirmLosses: true });
    const fresh = await mk('Nouveau', sub);
    expect(await access.canRead(as(u2), fresh)).toBe(true);
    expect(await access.canRead(as(u1), fresh)).toBe(false);
  });
});

describe('suppression avec ressources associées', () => {
  it('supprimer un dossier retire ses documents, contacts liés et procédures', async () => {
    const r = await mk('R');
    await admin.call('POST', `/api/v1/folders/${r}/procedures`, {
      kind: 'admin',
      title: 'P',
      body: 'b',
    });
    const c = (await admin.call('POST', '/api/v1/contacts', { name: 'C' })).json();
    await admin.call('PUT', `/api/v1/folders/${r}/contacts/${c.id}`, {});
    const doc = await admin.call('POST', `/api/v1/folders/${r}/documents`, 'bonjour', {
      'content-type': 'application/octet-stream',
      'x-file-name': 'a.txt',
    });
    expect(doc.statusCode).toBe(201);
    expect((await admin.call('DELETE', `/api/v1/folders/${r}`)).statusCode).toBe(204);
    expect(await db.procedure.count()).toBe(0);
    expect(await db.folderContact.count()).toBe(0);
    expect(await db.document.count()).toBe(0);
    expect(await db.contact.count()).toBe(1);
  });
});
