import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DocumentSummary, FolderDetail } from '@relais/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Client,
  type FakeClock,
  config,
  db,
  keyring,
  loginFull,
  makeApp,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';
import { AuditService } from '../identity/application/audit.service.js';
import { AccessService } from './application/access.service.js';
import { DocumentService } from './application/document.service.js';
import { FileStore } from './infrastructure/file-store.js';

let app: FastifyInstance;
let admin: Client;
let clock: FakeClock;
let folderId: string;

beforeEach(async () => {
  await resetDb();
  ({ app, clock } = await makeApp());
  admin = await loginFull(app, await seedOwner(), clock);
  const res = await admin.call('POST', '/api/v1/folders', {
    template: 'documents',
    name: 'Papiers',
  });
  folderId = (res.json() as FolderDetail).id;
});
afterAll(() => db.$disconnect());

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  randomBytes(2000),
]);

const upload = (name: string, body: Buffer | string, extra: Record<string, string> = {}) =>
  admin.call('POST', `/api/v1/folders/${folderId}/documents`, body, {
    'content-type': 'application/octet-stream',
    'x-file-name': encodeURIComponent(name),
    ...extra,
  });
const sent = async (name: string, body: Buffer | string) => {
  const res = await upload(name, body);
  expect(res.statusCode).toBe(201);
  return res.json() as DocumentSummary;
};

describe('dépôt', () => {
  it('chiffre le contenu au repos, calcule taille et empreinte, détecte le type côté serveur', async () => {
    const doc = await sent('Contrat.pdf', Buffer.from('%PDF-1.7\n' + 'confidentiel '.repeat(100)));
    expect(doc).toMatchObject({
      name: 'Contrat.pdf',
      mimeType: 'application/pdf',
      previewable: true,
    });
    expect(doc.size).toBe(9 + 1300);
    const dir = readdirSync(config.storageDir);
    expect(dir).toContain(`${doc.id}.enc`);
    expect(readFileSync(join(config.storageDir, `${doc.id}.enc`)).includes('confidentiel')).toBe(
      false,
    );
    expect(await db.auditEvent.count({ where: { type: 'document.upload' } })).toBe(1);
  });

  it('le type annoncé par le client est ignoré ; une fausse extension devient une pièce jointe', async () => {
    const res = await upload('fausse-image.png', '<script>alert(1)</script>', {
      'x-file-type': 'image/png',
    });
    const doc = res.json() as DocumentSummary;
    expect(doc.mimeType).toBe('application/octet-stream');
    expect(doc.previewable).toBe(false);
    const html = (await sent('page.html', '<html></html>')).mimeType;
    expect(html).toBe('application/octet-stream');
  });

  it('assainit le nom (chemins, contrôles) et refuse un nom vide ou mal encodé', async () => {
    expect((await sent('../../etc/passwd.txt', 'x')).name).toBe('etcpasswd.txt');
    expect((await upload('...', 'x')).statusCode).toBe(422);
    expect(
      (
        await admin.call('POST', `/api/v1/folders/${folderId}/documents`, 'x', {
          'content-type': 'application/octet-stream',
          'x-file-name': '%E0%A4%A',
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await admin.call('POST', `/api/v1/folders/${folderId}/documents`, 'x', {
          'content-type': 'application/octet-stream',
        })
      ).statusCode,
    ).toBe(422);
  });

  it('refuse un corps qui n’est pas binaire (JSON), un dossier absent et l’absence de session', async () => {
    const json = await admin.call(
      'POST',
      `/api/v1/folders/${folderId}/documents`,
      { a: 1 },
      {
        'x-file-name': 'a.txt',
      },
    );
    expect(json.statusCode).toBe(415);
    const empty = await admin.call('POST', `/api/v1/folders/${folderId}/documents`, undefined, {
      'x-file-name': 'a.txt',
    });
    expect(empty.statusCode).toBe(415);
    const missing = await admin.call('POST', '/api/v1/folders/inconnu/documents', 'x', {
      'content-type': 'application/octet-stream',
      'x-file-name': 'a.txt',
    });
    expect(missing.statusCode).toBe(404);
    expect(readdirSync(config.storageDir).filter((f) => f.endsWith('.part'))).toEqual([]);
  });

  it('accepte un fichier vide', async () => {
    const res = await upload('vide.txt', Buffer.alloc(0));
    expect(res.statusCode).toBe(201);
    const doc = res.json() as DocumentSummary;
    expect(doc.size).toBe(0);
    const dl = await admin.call('GET', `/api/v1/documents/${doc.id}/content`);
    expect(dl.statusCode).toBe(200);
    expect(dl.rawPayload.length).toBe(0);
  });

  it('applique la taille maximale (en-tête, puis flux) sans laisser de résidu', async () => {
    const big = Buffer.alloc(config.maxUploadBytes + 1, 1);
    const flow = await upload('gros.bin', big);
    expect(flow.statusCode).toBe(413);
    expect(flow.json().code).toBe('file_too_large');
    const header = await upload('gros2.bin', 'x', {
      'content-length': String(config.maxUploadBytes + 1),
    });
    expect(header.statusCode).toBe(413);
    expect(await db.document.count()).toBe(0);
    expect(readdirSync(config.storageDir).filter((f) => f.endsWith('.part'))).toEqual([]);
  });

  it('un dossier supprimé pendant le dépôt : refus 404 sans contenu orphelin', async () => {
    const files = new FileStore(config.storageDir, keyring);
    const access = new AccessService(db);
    const service = new DocumentService(db, access, new AuditService(db, clock), files, 1000);
    const spy = vi.spyOn(db.folder, 'findUnique').mockResolvedValueOnce({ id: 'fantome' } as never);
    const before = readdirSync(config.storageDir).length;
    await expect(
      service.upload(
        '00000000-0000-4000-8000-000000000000',
        'a.txt',
        (async function* () {
          yield Buffer.from('x');
        })(),
        { ownerId: 'o', correlationId: 'c' },
      ),
    ).rejects.toMatchObject({ status: 404 });
    spy.mockRestore();
    expect(readdirSync(config.storageDir).length).toBe(before);
  });

  it('une erreur inattendue à l’enregistrement est propagée, le contenu est retiré', async () => {
    const files = new FileStore(config.storageDir, keyring);
    const service = new DocumentService(
      db,
      new AccessService(db),
      new AuditService(db, clock),
      files,
      1000,
    );
    const before = readdirSync(config.storageDir).length;
    const spy = vi
      .spyOn(db.document, 'create')
      .mockRejectedValueOnce(new Error('base indisponible'));
    await expect(
      service.upload(
        folderId,
        'a.txt',
        (async function* () {
          yield Buffer.from('x');
        })(),
        { ownerId: 'o', correlationId: 'c' },
      ),
    ).rejects.toThrow('base indisponible');
    spy.mockRestore();
    expect(readdirSync(config.storageDir).length).toBe(before);
  });
});

describe('lecture, aperçu et téléchargement', () => {
  it('liste et télécharge en pièce jointe par défaut, en-têtes de sécurité compris', async () => {
    const doc = await sent('Photo é.png', PNG);
    const list = (await admin.call('GET', `/api/v1/folders/${folderId}/documents`)).json()
      .documents;
    expect(list).toHaveLength(1);
    const res = await admin.call('GET', `/api/v1/documents/${doc.id}/content`);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(PNG)).toBe(true);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toBe(
      "attachment; filename*=UTF-8''Photo%20%C3%A9.png",
    );
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(await db.auditEvent.count({ where: { type: 'document.download' } })).toBe(1);
  });

  it('aperçu intégré pour les types sûrs seulement', async () => {
    const png = await sent('a.png', PNG);
    const txt = await sent('n.txt', 'bonjour');
    const exe = await sent('a.exe', 'MZ');
    const view = async (d: DocumentSummary) =>
      admin.call('GET', `/api/v1/documents/${d.id}/content?inline=1`);
    const a = await view(png);
    expect(a.headers['content-type']).toBe('image/png');
    expect(a.headers['content-disposition']).toMatch(/^inline;/);
    const b = await view(txt);
    expect(b.headers['content-type']).toBe('text/plain; charset=utf-8');
    const c = await view(exe);
    expect(c.headers['content-type']).toBe('application/octet-stream');
    expect(c.headers['content-disposition']).toMatch(/^attachment;/);
    expect(
      (await admin.call('GET', `/api/v1/documents/${png.id}/content?inline=oui`)).statusCode,
    ).toBe(422);
  });

  it('reprise de téléchargement par plage (206) et plages invalides (416)', async () => {
    const data = randomBytes(200_000);
    const doc = await sent('gros.bin', data);
    const part = await admin.call('GET', `/api/v1/documents/${doc.id}/content`, undefined, {
      range: 'bytes=70000-70999',
    });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 70000-70999/200000');
    expect(part.headers['content-length']).toBe('1000');
    expect(part.rawPayload.equals(data.subarray(70000, 71000))).toBe(true);
    const tail = await admin.call('GET', `/api/v1/documents/${doc.id}/content`, undefined, {
      range: 'bytes=-10',
    });
    expect(tail.rawPayload.equals(data.subarray(199_990))).toBe(true);
    for (const range of ['bytes=300000-', 'bytes=0-1,5-6', 'pas-une-plage']) {
      const bad = await admin.call('GET', `/api/v1/documents/${doc.id}/content`, undefined, {
        range,
      });
      expect(bad.statusCode).toBe(416);
    }
    // Les plages ne commençant pas à 0 (reprises) ne sont pas journalisées comme un nouveau téléchargement.
    expect(await db.auditEvent.count({ where: { type: 'document.download' } })).toBe(0);
  });

  it('un contenu altéré sur disque n’est jamais servi', async () => {
    const doc = await sent('a.bin', randomBytes(1000));
    const file = join(config.storageDir, `${doc.id}.enc`);
    const raw = readFileSync(file);
    raw[30]! ^= 1;
    (await import('node:fs')).writeFileSync(file, raw);
    const res = await admin.call('GET', `/api/v1/documents/${doc.id}/content`);
    expect(res.rawPayload.length).toBeLessThan(1000);
  });

  it('document inconnu : 404', async () => {
    expect((await admin.call('GET', '/api/v1/documents/inconnu/content')).statusCode).toBe(404);
  });
});

describe('renommage et suppression', () => {
  it('renomme sans changer la manière dont le fichier est servi', async () => {
    const doc = await sent('a.txt', 'x');
    const res = await admin.call('PATCH', `/api/v1/documents/${doc.id}`, { name: 'script.html' });
    expect(res.json()).toMatchObject({ name: 'script.html', mimeType: 'text/plain' });
    expect(
      (await admin.call('PATCH', `/api/v1/documents/${doc.id}`, { name: '///' })).statusCode,
    ).toBe(422);
    expect((await admin.call('PATCH', '/api/v1/documents/inconnu', { name: 'a' })).statusCode).toBe(
      404,
    );
  });

  it('supprime le document et son contenu chiffré', async () => {
    const doc = await sent('a.txt', 'x');
    expect((await admin.call('DELETE', `/api/v1/documents/${doc.id}`)).statusCode).toBe(204);
    expect(readdirSync(config.storageDir)).not.toContain(`${doc.id}.enc`);
    expect((await admin.call('DELETE', `/api/v1/documents/${doc.id}`)).statusCode).toBe(404);
    expect((await admin.call('GET', `/api/v1/documents/${doc.id}/content`)).statusCode).toBe(404);
  });
});

describe('autorisation', () => {
  it('une personne de confiance lit un document seulement via une racine autorisée', async () => {
    const files = new FileStore(config.storageDir, keyring);
    const access = new AccessService(db);
    const service = new DocumentService(db, access, new AuditService(db, clock), files, 1000);
    const doc = await sent('a.txt', 'secret');
    const user = await db.trustedUser.create({ data: { displayName: 'Alice' } });
    const subject = { kind: 'trusted', trustedUserId: user.id } as const;
    const actor = { ownerId: 'o', correlationId: 'c' };
    await expect(service.open(subject, doc.id, undefined, actor)).rejects.toMatchObject({
      status: 404,
    });
    await expect(service.list(subject, folderId)).rejects.toMatchObject({ status: 404 });
    await db.rootGrant.create({ data: { trustedUserId: user.id, rootFolderId: folderId } });
    const opened = await service.open(subject, doc.id, undefined, actor);
    expect(Buffer.concat(await opened.stream.toArray()).toString()).toBe('secret');
    // Révocation : la lecture suivante (même une reprise par plage) est refusée immédiatement.
    await db.rootGrant.deleteMany({});
    await expect(service.open(subject, doc.id, 'bytes=1-2', actor)).rejects.toMatchObject({
      status: 404,
    });
  });
});
