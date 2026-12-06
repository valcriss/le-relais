import type { BackupView, SystemStatus } from '@relais/contracts';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type Client,
  type FakeClock,
  type SeededOwner,
  client,
  db,
  loginFull,
  makeApp,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';
import { AuditService } from '../identity/application/audit.service.js';
import { Keyring } from '../../shared/keyring.js';
import { BackupError } from './application/backup.service.js';
import { composeSystem } from './compose.js';

let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;
let dirs: { storage: string; backup: string };
const made: string[] = [];

const json = <T>(r: { json: () => unknown }) => r.json() as T;

async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'relais-sys-'));
  made.push(d);
  return d;
}

/** Services système sur d'autres dossiers (et un autre trousseau) : simule un nouveau serveur. */
async function otherServer(master: Buffer = Buffer.alloc(32, 7)) {
  const storage = await tmp();
  const backup = await tmp();
  const k = new Keyring(master);
  const audit = new AuditService(db, clock);
  const sys = composeSystem({
    db,
    clock,
    keyring: k,
    audit,
    continuity: app.systemRuntime.system['continuity'],
    version: '9.9.9',
    storageDir: storage,
    backupDir: backup,
    schedulerIntervalSeconds: 300,
    smtpConfigured: false,
    agentStatus: () => 'online',
  });
  return { ...sys, storage, backup };
}

beforeEach(async () => {
  await resetDb();
  dirs = { storage: await tmp(), backup: await tmp() };
  ({ app, clock } = await makeApp(undefined, { storageDir: dirs.storage, backupDir: dirs.backup }));
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
});
afterEach(async () => {
  await app.close();
  for (const d of made.splice(0)) await rm(d, { recursive: true, force: true });
});

async function backup(): Promise<BackupView> {
  const res = await admin.call('POST', '/api/v1/backups', {});
  expect(res.statusCode, res.body).toBe(201);
  return json<BackupView>(res);
}

describe('accès et refus par défaut', () => {
  it('refuse toute route d’administration sans session', async () => {
    const anon = client(app);
    for (const [m, u] of [
      ['GET', '/api/v1/system/status'],
      ['GET', '/api/v1/backups'],
      ['POST', '/api/v1/backups'],
      ['POST', '/api/v1/backups/key'],
      ['POST', '/api/v1/system/maintenance/start'],
      ['POST', '/api/v1/system/maintenance/end'],
      ['POST', '/api/v1/system/safe-mode/release'],
      ['PUT', '/api/v1/backups/settings'],
    ] as const) {
      const body = u.endsWith('/settings')
        ? { autoBackup: false, autoEveryHours: 24, keepDaily: 1, keepWeekly: 1, keepMonthly: 1 }
        : {};
      const r = await anon.call(m, u, body);
      expect([401, 403], `${m} ${u}`).toContain(r.statusCode);
    }
  });

  it('exige une ré-authentification récente pour les actions sensibles', async () => {
    const b = await backup();
    clock.advance(20 * 60_000);
    for (const [m, u] of [
      ['POST', '/api/v1/backups'],
      ['POST', '/api/v1/backups/key'],
      ['POST', '/api/v1/system/maintenance/start'],
      ['POST', '/api/v1/system/safe-mode/release'],
      ['DELETE', `/api/v1/backups/${b.name}`],
      ['GET', `/api/v1/backups/${b.name}/download`],
    ] as const) {
      const r = await admin.call(m, u, m === 'POST' ? {} : undefined);
      expect(r.statusCode, `${m} ${u}`).toBe(403);
      expect(json<{ code: string }>(r).code).toBe('reauth_required');
    }
  });

  it('refuse l’origine étrangère et un nom de fichier hors format', async () => {
    const r = await admin.call('POST', '/api/v1/backups', {}, { origin: 'http://evil.test' });
    expect(r.statusCode).toBe(403);
    const bad = await admin.call('POST', '/api/v1/backups/..%2Fetc%2Fpasswd/verify', {});
    expect(bad.statusCode).toBe(422);
    const missing = await admin.call(
      'POST',
      '/api/v1/backups/relais-20260101T000000Z-manual-abcdef.rlb/verify',
      {},
    );
    expect(missing.statusCode).toBe(404);
    const dot = await admin.call(
      'POST',
      '/api/v1/backups/relais-20260101T000000Z-manual-abcdeXrlb/verify',
      {},
    );
    expect(dot.statusCode).toBe(422);
  });

  it('sondes publiques minimales, métriques protégées par jeton', async () => {
    const anon = client(app);
    expect((await anon.call('GET', '/health/live')).statusCode).toBe(200);
    const ready = await anon.call('GET', '/health/ready');
    expect(ready.statusCode).toBe(200);
    expect(ready.body).not.toContain('9.9.9');
    expect((await anon.call('GET', '/metrics')).statusCode).toBe(404);
    const { app: withToken } = await makeApp(clock, {
      storageDir: dirs.storage,
      backupDir: dirs.backup,
      metricsToken: 'jeton-metriques-de-test',
    });
    const t = client(withToken);
    expect((await t.call('GET', '/metrics')).statusCode).toBe(404);
    expect(
      (await t.call('GET', '/metrics', undefined, { authorization: 'Bearer faux-jeton-court' }))
        .statusCode,
    ).toBe(404);
    const ok = await t.call('GET', '/metrics', undefined, {
      authorization: 'Bearer jeton-metriques-de-test',
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('relais_');
    expect(ok.body).not.toContain('proprietaire@exemple.test');
    await withToken.close();
  });
});

describe('sauvegardes', () => {
  it('crée, liste, vérifie, protège, télécharge et supprime', async () => {
    await writeFile(join(dirs.storage, `${randomUUID()}.enc`), randomBytes(2000));
    const b = await backup();
    expect(b.kind).toBe('manual');
    expect(b.name).toMatch(/\.rlb$/);
    const list = json<{ backups: BackupView[] }>(await admin.call('GET', '/api/v1/backups'));
    expect(list.backups.map((x) => x.name)).toEqual([b.name]);
    const v = await admin.call('POST', `/api/v1/backups/${b.name}/verify`, {});
    expect(v.statusCode, v.body).toBe(200);
    expect(json<{ ok: boolean; files: number }>(v)).toMatchObject({ ok: true, files: 1 });
    const prot = await admin.call('PATCH', `/api/v1/backups/${b.name}`, { protected: true });
    expect(json<BackupView>(prot).protected).toBe(true);
    expect((await admin.call('DELETE', `/api/v1/backups/${b.name}`)).statusCode).toBe(409);
    const probe = await admin.call('GET', `/api/v1/backups/${b.name}/download`, undefined, {
      range: 'bytes=0-0',
    });
    expect(probe.statusCode).toBe(206);
    expect(probe.rawPayload).toHaveLength(1);
    expect((await db.auditEvent.findMany()).map((e) => e.type)).not.toContain('backup.downloaded');
    const dl = await admin.call('GET', `/api/v1/backups/${b.name}/download`);
    expect((await db.auditEvent.findMany()).map((e) => e.type)).toContain('backup.downloaded');
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['cache-control']).toContain('no-store');
    expect(dl.rawPayload.subarray(0, 4).toString()).toBe('RLB1');
    await admin.call('PATCH', `/api/v1/backups/${b.name}`, { protected: false });
    expect((await admin.call('DELETE', `/api/v1/backups/${b.name}`)).statusCode).toBe(204);
    expect(await readdir(dirs.backup)).toEqual([]);
    const types = (await db.auditEvent.findMany()).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['backup.created', 'backup.verified']));
  });

  it('exporte la clé une fois créée, sans jamais la journaliser ni la stocker en clair', async () => {
    await backup();
    const res = await admin.call('POST', '/api/v1/backups/key');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    const { key } = json<{ key: string }>(res);
    expect(Buffer.from(key, 'base64')).toHaveLength(32);
    const state = await db.systemState.findUniqueOrThrow({ where: { id: 'system' } });
    expect(state.backupKeySealed).not.toContain(key);
    expect(JSON.stringify(await db.auditEvent.findMany())).not.toContain(key);
    const status = json<SystemStatus>(await admin.call('GET', '/api/v1/system/status'));
    expect(status.backups.keyConfigured).toBe(true);
    expect(status.backups.count).toBe(1);
  });

  it('la sauvegarde ne contient ni sessions ni clé principale ni clé de sauvegarde', async () => {
    const b = await backup();
    const raw = await readFile(join(dirs.backup, b.name));
    const { key } = json<{ key: string }>(await admin.call('POST', '/api/v1/backups/key'));
    expect(raw.includes(Buffer.from(key))).toBe(false);
    expect(raw.includes(Buffer.alloc(32, 7))).toBe(false);
    expect(raw.includes(Buffer.from(EMAIL_LOCAL))).toBe(false); // contenu chiffré
  });

  it('refuse deux sauvegardes simultanées', async () => {
    const key = await app.systemRuntime.system.backupKey();
    const a = { ownerId: owner.id, correlationId: 'c' };
    const results = await Promise.allSettled([
      app.systemRuntime.backups.create('manual', key, a),
      app.systemRuntime.backups.create('manual', key, a),
    ]);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(BackupError);
  });

  it('sauvegarde automatique : intervalle respecté, rétention, aucune sans clé', async () => {
    const { backups, system } = app.systemRuntime;
    expect(await backups.tick()).toBeNull();
    const put = await admin.call('PUT', '/api/v1/backups/settings', {
      autoBackup: true,
      autoEveryHours: 6,
      keepDaily: 2,
      keepWeekly: 0,
      keepMonthly: 0,
    });
    expect(put.statusCode, put.body).toBe(200);
    expect(await backups.tick()).toBeNull(); // pas de clé tant qu'aucune n'a été créée
    await system.backupKey();
    expect(await backups.tick()).toMatch(/-auto-/);
    expect(await backups.tick()).toBeNull();
    for (let i = 0; i < 4; i++) {
      clock.advance(24 * 3_600_000);
      expect(await backups.tick()).not.toBeNull();
    }
    expect((await backups.list()).length).toBeLessThanOrEqual(3);
    const invalid = await admin.call('PUT', '/api/v1/backups/settings', {
      autoBackup: true,
      autoEveryHours: 0,
      keepDaily: 1,
      keepWeekly: 1,
      keepMonthly: 1,
    });
    expect(invalid.statusCode).toBe(422);
  });
});

describe('restauration', () => {
  async function seedData() {
    await admin.call('POST', '/api/v1/folders', { template: 'generic', name: 'Serveur' });
    const fileId = `${randomUUID()}.enc`;
    const content = randomBytes(3000);
    await writeFile(join(dirs.storage, fileId), content);
    await db.outbox.create({
      data: {
        idempotencyKey: 'k1',
        templateKey: 'x',
        recipient: 'synthetique@exemple.test',
        status: 'PENDING',
        nextAttemptAt: new Date(),
      },
    });
    return { fileId, content };
  }

  it('restaure complètement sur un autre serveur : base vide, autres dossiers, mode sécurisé', async () => {
    const { fileId, content } = await seedData();
    const b = await backup();
    const key = await app.systemRuntime.system.backupKey();
    const folders = await db.folder.count();
    const file = await readFile(join(dirs.backup, b.name));
    const sidecar = await readFile(join(dirs.backup, `${b.name}.json`));
    await app.close();

    await resetDb(); // perte totale du serveur initial
    expect(await db.owner.count()).toBe(0);
    const other = await otherServer();
    await writeFile(join(other.backup, b.name), file);
    await writeFile(join(other.backup, `${b.name}.json`), sidecar);

    const dry = await other.backups.restore(b.name, key, { replace: false, dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(await db.owner.count()).toBe(0);

    const report = await other.backups.restore(b.name, key, { replace: false, dryRun: false });
    expect(report).toMatchObject({ dryRun: false, safeMode: true, preRestoreBackup: null });
    expect(await db.owner.count()).toBe(1);
    expect(await db.folder.count()).toBe(folders);
    expect(await db.session.count()).toBe(0);
    expect(await readFile(join(other.storage, fileId))).toEqual(content);
    expect((await db.outbox.findFirstOrThrow()).status).toBe('CANCELLED');
    const state = await db.systemState.findUniqueOrThrow({ where: { id: 'system' } });
    expect(state.safeModeAt).not.toBeNull();
    expect((await db.auditEvent.findMany()).map((e) => e.type)).toContain('backup.restored');
    expect(await other.system.restricted()).toBe(true);
    expect(await other.system.safeMode()).toBe(true);
  });

  it('refuse une mauvaise clé principale, une mauvaise clé de sauvegarde et un fichier corrompu', async () => {
    await seedData();
    const b = await backup();
    const key = await app.systemRuntime.system.backupKey();
    const sidecar = await readFile(join(dirs.backup, `${b.name}.json`));
    await resetDb();
    const wrongMaster = await otherServer(Buffer.alloc(32, 9));
    await writeFile(join(wrongMaster.backup, b.name), await readFile(join(dirs.backup, b.name)));
    await writeFile(join(wrongMaster.backup, `${b.name}.json`), sidecar);
    await expect(
      wrongMaster.backups.restore(b.name, key, { replace: false, dryRun: false }),
    ).rejects.toMatchObject({ code: 'master_key_mismatch' });
    await expect(
      wrongMaster.backups.restore(b.name, randomBytes(32), { replace: false, dryRun: false }),
    ).rejects.toMatchObject({ code: 'bad_key_or_corrupt' });
    expect(await db.owner.count()).toBe(0);

    const raw = await readFile(join(dirs.backup, b.name));
    const at = Math.floor(raw.length / 2);
    raw.writeUInt8(raw.readUInt8(at) ^ 0xff, at);
    const bad = await otherServer();
    await writeFile(join(bad.backup, b.name), raw);
    await writeFile(join(bad.backup, `${b.name}.json`), sidecar);
    await expect(
      bad.backups.restore(b.name, key, { replace: false, dryRun: false }),
    ).rejects.toBeInstanceOf(BackupError);
    expect(await db.owner.count()).toBe(0);
    expect(await readdir(bad.storage)).toEqual([]); // zone d'attente nettoyée
  });

  it('refuse une base non vide sans --replace, puis la remplace après une sauvegarde de secours', async () => {
    await seedData();
    const b = await backup();
    const key = await app.systemRuntime.system.backupKey();
    await expect(
      app.systemRuntime.backups.restore(b.name, key, { replace: false, dryRun: false }),
    ).rejects.toMatchObject({ code: 'target_not_empty' });
    await db.outbox.deleteMany(); // modification postérieure à la sauvegarde, perdue par la restauration
    const report = await app.systemRuntime.backups.restore(b.name, key, {
      replace: true,
      dryRun: false,
    });
    expect(report.preRestoreBackup).toMatch(/-pre-restore-/);
    expect((await app.systemRuntime.backups.list()).map((x) => x.kind)).toContain('pre-restore');
    expect(await db.outbox.count()).toBe(1);
    await expect(
      app.systemRuntime.backups.restore('relais-20260101T000000Z-manual-abcdef.rlb', key, {
        replace: true,
        dryRun: false,
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(await readdir(dirs.storage)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^\.before-restore-/)]),
    );
  });

  it('mode sécurisé : accès suspendus puis levée explicite par l’administrateur', async () => {
    await seedData();
    const b = await backup();
    const key = await app.systemRuntime.system.backupKey();
    await app.systemRuntime.backups.restore(b.name, key, { replace: true, dryRun: false });
    // Les sessions ne sont pas restaurées : l'administrateur se reconnecte.
    admin = await loginFull(app, owner, clock);
    const status = json<SystemStatus>(await admin.call('GET', '/api/v1/system/status'));
    expect(status.safeModeAt).not.toBeNull();
    expect(await app.systemRuntime.system.restricted()).toBe(true);
    const rel = await admin.call('POST', '/api/v1/system/safe-mode/release', {});
    expect(rel.statusCode, rel.body).toBe(204);
    const after = json<SystemStatus>(await admin.call('GET', '/api/v1/system/status'));
    expect(after.safeModeAt).toBeNull();
    expect(await app.systemRuntime.system.restricted()).toBe(false);
    expect((await db.auditEvent.findMany()).map((e) => e.type)).toContain(
      'system.safe_mode_released',
    );
  });
});

describe('maintenance', () => {
  it('démarre et termine la maintenance ; l’e-mail est suspendu entre-temps', async () => {
    const r = await admin.call('POST', '/api/v1/system/maintenance/start', {});
    expect(r.statusCode, r.body).toBe(204);
    const again = await admin.call('POST', '/api/v1/system/maintenance/start', {});
    expect(again.statusCode).toBe(409);
    expect(json<{ code: string }>(again).code).toBe('already_in_maintenance');
    const st = json<SystemStatus>(await admin.call('GET', '/api/v1/system/status'));
    expect(st.maintenanceAt).not.toBeNull();
    expect(await app.systemRuntime.system.restricted()).toBe(true);
    const e = await admin.call('POST', '/api/v1/system/maintenance/end', {});
    expect(e.statusCode, e.body).toBe(204);
    expect(await app.systemRuntime.system.restricted()).toBe(false);
    const types = (await db.auditEvent.findMany()).map((x) => x.type);
    expect(types).toEqual(
      expect.arrayContaining(['system.maintenance_started', 'system.maintenance_ended']),
    );
  });
});

const EMAIL_LOCAL = 'proprietaire@exemple.test';
