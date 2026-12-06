import { execSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../db.js';
import { Keyring } from '../../shared/keyring.js';
import {
  FakeClock,
  TEST_URL,
  db,
  loginFull,
  makeApp,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';
import { AuditService } from '../identity/application/audit.service.js';
import { backedUpTables } from './infrastructure/database.js';
import { composeSystem } from './compose.js';

/**
 * Qualification (lot 9) : restauration dans une SECONDE base PostgreSQL vierge et migrée, avec d'autres dossiers
 * de fichiers et un trousseau neuf reconstruit depuis la même clé principale — l'équivalent d'un nouveau serveur.
 * La base source reste intacte (aucune écriture, aucun e-mail).
 */
const NAME = 'relais_restore_test';
const url2 = TEST_URL.replace(/\/[^/?]+(\?|$)/, `/${NAME}$1`);
const admin = () =>
  new Client({ connectionString: TEST_URL.replace(/\/[^/?]+(\?|$)/, '/postgres$1') });
let db2: Db;
const dirs: string[] = [];
const tmp = async () => {
  const d = await mkdtemp(join(tmpdir(), 'relais-restore-'));
  dirs.push(d);
  return d;
};

beforeAll(async () => {
  const c = admin();
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await c.query(`CREATE DATABASE ${NAME}`);
  await c.end();
  execSync('pnpm exec prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: url2 },
    stdio: 'pipe',
  });
  db2 = createDb(url2);
}, 120_000);

afterAll(async () => {
  await db2.$disconnect();
  const c = admin();
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await c.end();
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function counts(q: Db): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of await backedUpTables(q)) {
    const r = await q.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${t}"`);
    out[t] = Number(r[0]!.n);
  }
  return out;
}

describe('restauration dans une seconde base', () => {
  it('reproduit à l’identique les données, annule les envois, bloque en mode sécurisé, sans toucher la source', async () => {
    await resetDb();
    const storage = await tmp();
    const backup = await tmp();
    const clock = new FakeClock();
    const { app } = await makeApp(clock, { storageDir: storage, backupDir: backup });
    const owner = await seedOwner();
    const admin1 = await loginFull(app, owner, clock);
    for (const name of ['Serveur', 'Famille']) {
      const r = await admin1.call('POST', '/api/v1/folders', { template: 'generic', name });
      expect(r.statusCode).toBe(201);
    }
    const fileId = `${randomUUID()}.enc`;
    const content = randomBytes(5000);
    await writeFile(join(storage, fileId), content);
    await db.outbox.create({
      data: {
        idempotencyKey: 'q1',
        templateKey: 'x',
        recipient: 'synthetique@exemple.test',
        nextAttemptAt: new Date(),
      },
    });

    const created = await admin1.call('POST', '/api/v1/backups', {});
    expect(created.statusCode).toBe(201);
    const name = (created.json() as { name: string }).name;
    const key = await app.systemRuntime.system.backupKey();
    const before = await counts(db);
    const sourceSafeMode = await db.systemState.findUniqueOrThrow({ where: { id: 'system' } });
    await app.close();

    // Nouveau « serveur » : dossiers vides, trousseau reconstruit, base vierge migrée.
    expect(Object.values(await counts(db2)).reduce((a, b) => a + b, 0)).toBe(0);
    const storage2 = await tmp();
    const backup2 = await tmp();
    await writeFile(join(backup2, name), await readFile(join(backup, name)));
    await writeFile(join(backup2, `${name}.json`), await readFile(join(backup, `${name}.json`)));
    const sys = composeSystem({
      db: db2,
      clock,
      keyring: new Keyring(Buffer.alloc(32, 7)),
      audit: new AuditService(db2, clock),
      continuity: {
        startMaintenance: async () => undefined,
        endMaintenance: async () => undefined,
      },
      version: '9.9.9',
      storageDir: storage2,
      backupDir: backup2,
      schedulerIntervalSeconds: 300,
      smtpConfigured: false,
      agentStatus: () => 'online',
    });
    const report = await sys.backups.restore(name, key, { replace: false, dryRun: false });
    expect(report.safeMode).toBe(true);

    const after = await counts(db2);
    expect(after).toEqual(before);
    const o1 = await db.owner.findFirstOrThrow();
    const o2 = await db2.owner.findFirstOrThrow();
    expect(o2).toEqual(o1);
    expect(await db2.folder.count()).toBe(2);
    expect(await db2.session.count()).toBe(0);
    expect((await db2.outbox.findFirstOrThrow()).status).toBe('CANCELLED');
    expect(
      (await db2.systemState.findUniqueOrThrow({ where: { id: 'system' } })).safeModeAt,
    ).not.toBeNull();
    expect(await sys.system.restricted()).toBe(true);
    expect(await readFile(join(storage2, fileId))).toEqual(content);
    expect(await readdir(storage2)).toEqual([fileId]);
    // La source n'a pas bougé.
    expect((await db.outbox.findFirstOrThrow()).status).toBe('PENDING');
    expect((await db.systemState.findUniqueOrThrow({ where: { id: 'system' } })).safeModeAt).toBe(
      sourceSafeMode.safeModeAt,
    );
  });
});
