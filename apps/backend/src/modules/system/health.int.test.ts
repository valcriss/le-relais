import type { SystemStatus } from '@relais/contracts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAgent, type Listener, startAgentListener } from '../../../test/agents.js';
import {
  type Client,
  type FakeClock,
  type SeededOwner,
  RecordingCourier,
  FakeReferents,
  db,
  keyring,
  loginFull,
  makeApp,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';
import { composeContinuity } from '../continuity/compose.js';
import { silentLogger } from '../continuity/application/ports.js';
import { AuditService } from '../identity/application/audit.service.js';

let app: FastifyInstance;
let clock: FakeClock;
let admin: Client;
let owner: SeededOwner;
let dirs: string[];

const json = <T>(r: { json: () => unknown }) => r.json() as T;
const level = (s: SystemStatus, id: string) => s.checks.find((c) => c.id === id)!.level;
const status = async () => json<SystemStatus>(await admin.call('GET', '/api/v1/system/status'));

beforeEach(async () => {
  await resetDb();
  dirs = [await mkdtemp(join(tmpdir(), 'relais-h-')), await mkdtemp(join(tmpdir(), 'relais-h-'))];
  ({ app, clock } = await makeApp(undefined, { storageDir: dirs[0]!, backupDir: dirs[1]! }));
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

describe('supervision', () => {
  it('état initial : constats sobres, sans donnée sensible', async () => {
    const s = await status();
    expect(level(s, 'database')).toBe('ok');
    expect(level(s, 'mode')).toBe('ok');
    expect(level(s, 'scheduler')).toBe('unknown');
    expect(level(s, 'smtp')).toBe('warning');
    expect(level(s, 'backup')).toBe('warning');
    expect(level(s, 'agents')).toBe('ok');
    expect(level(s, 'independent-copy')).toBe('warning');
    expect(['ok', 'warning', 'critical']).toContain(level(s, 'storage'));
    expect(JSON.stringify(s)).not.toContain('proprietaire@exemple.test');
    expect(s.backups.independentCopy).toBe(false);
  });

  it('scheduler : récent = ok, silencieux depuis trop longtemps = critique', async () => {
    await app.systemRuntime.system.touchScheduler();
    expect(level(await status(), 'scheduler')).toBe('ok');
    clock.advance(16 * 60_000);
    admin = await loginFull(app, owner, clock);
    expect(level(await status(), 'scheduler')).toBe('critical');
  });

  it('sauvegardes : ancienne sans automatique = avertissement, avec = critique', async () => {
    const key = await app.systemRuntime.system.backupKey();
    await app.systemRuntime.backups.create('manual', key, { ownerId: 'x', correlationId: 'c' });
    expect(level(await status(), 'backup')).toBe('ok');
    const old = new Date(clock.now().getTime() - 3 * 86_400_000);
    const list = await app.systemRuntime.backups.list();
    const { writeFile, readFile } = await import('node:fs/promises');
    const meta = join(dirs[1]!, `${list[0]!.name}.json`);
    const m = JSON.parse(await readFile(meta, 'utf8')) as Record<string, unknown>;
    await writeFile(meta, JSON.stringify({ ...m, createdAt: old.toISOString() }));
    expect(level(await status(), 'backup')).toBe('warning');
    await db.systemState.update({ where: { id: 'system' }, data: { autoBackup: true } });
    expect(level(await status(), 'backup')).toBe('critical');
    await writeFile(
      meta,
      JSON.stringify({
        ...m,
        createdAt: clock.now().toISOString(),
        verifiedAt: clock.now().toISOString(),
        verifyOk: false,
      }),
    );
    const s = await status();
    expect(level(s, 'backup')).toBe('critical');
    expect(s.checks.find((c) => c.id === 'backup')!.detail).toContain('contrôle en échec');
  });

  it('messagerie, délivrabilité, plan, agents et certificats', async () => {
    const { app: smtp, clock: c2 } = await makeApp(clock, {
      smtpUrl: 'smtp://127.0.0.1:1',
      storageDir: dirs[0]!,
      backupDir: dirs[1]!,
    });
    const a2 = await loginFull(smtp, owner, c2);
    const get = async () => json<SystemStatus>(await a2.call('GET', '/api/v1/system/status'));
    expect(level(await get(), 'smtp')).toBe('ok');
    await db.outbox.create({
      data: {
        idempotencyKey: 'dead',
        templateKey: 't',
        recipient: 'a@exemple.test',
        status: 'DEAD',
        nextAttemptAt: new Date(),
      },
    });
    expect(level(await get(), 'smtp')).toBe('critical');
    await db.outbox.deleteMany();
    await db.outbox.create({
      data: {
        idempotencyKey: 'ok',
        templateKey: 't',
        recipient: 'a@exemple.test',
        status: 'ACCEPTED',
        acceptedAt: clock.now(),
        nextAttemptAt: new Date(),
      },
    });
    expect((await get()).checks.find((c) => c.id === 'smtp')!.detail).toContain('Dernier envoi');
    await db.outbox.deleteMany();

    await db.continuitySettings.create({
      data: {
        id: 1,
        cycleId: 'c1',
        lastConfirmationAt: clock.now(),
        lastDeliveryTestAt: new Date(clock.now().getTime() - 40 * 86_400_000),
        schedulerBlocked: true,
      },
    });
    const s = await get();
    expect(level(s, 'deliverability')).toBe('warning');
    expect(level(s, 'plan')).toBe('warning');
    await db.continuitySettings.update({
      where: { id: 1 },
      data: { lastDeliveryTestAt: clock.now(), schedulerBlocked: false },
    });
    const s2 = await get();
    expect(level(s2, 'deliverability')).toBe('ok');
    expect(level(s2, 'plan')).toBe('ok');
    await smtp.close();
  });

  it('base injoignable : sonde prête = 503, un seul constat critique', async () => {
    vi.spyOn(db, '$queryRawUnsafe').mockRejectedValue(new Error('down'));
    const r = await admin.call('GET', '/health/ready');
    expect(r.statusCode).toBe(503);
    expect(r.body).not.toContain('down');
    const checks = await app.systemRuntime.health.checks();
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ id: 'database', level: 'critical' });
  });

  it('stockage : répertoire absent = inconnu', async () => {
    await rm(dirs[0]!, { recursive: true, force: true });
    expect(level(await status(), 'storage')).toBe('unknown');
  });

  it('métriques : états agrégés seulement', async () => {
    const text = await app.systemRuntime.health.metrics();
    expect(text).toContain('relais_up 1');
    expect(text).toContain('relais_safe_mode 0');
    expect(text).toContain('relais_backup_last_timestamp_seconds 0');
    const key = await app.systemRuntime.system.backupKey();
    await app.systemRuntime.backups.create('manual', key, { ownerId: 'x', correlationId: 'c' });
    expect(await app.systemRuntime.health.metrics()).toMatch(/relais_backups 1/);
  });
});

describe('mode sécurisé et maintenance : ce qui est bloqué', () => {
  it('un agent enrôlé reçoit 503 en mode sécurisé, puis reprend à la levée', async () => {
    const listener: Listener = await startAgentListener(app);
    const enr = await admin.call('POST', '/api/v1/agents/enrollment', { name: 'NAS test' });
    const agent = await new FakeAgent(listener).prepare();
    expect((await agent.enroll(json<{ token: string }>(enr).token)).status).toBe(201);
    expect((await agent.heartbeat()).status).toBe(200);
    await db.systemState.upsert({
      where: { id: 'system' },
      update: { safeModeAt: clock.now() },
      create: { id: 'system', safeModeAt: clock.now() },
    });
    const blocked = await agent.heartbeat();
    expect(blocked.status).toBe(503);
    expect(blocked.json<{ code: string }>().code).toBe('safe_mode');
    expect((await agent.poll(0)).status).toBe(503);
    const rel = await admin.call('POST', '/api/v1/system/safe-mode/release', {});
    expect(rel.statusCode).toBe(204);
    expect((await agent.heartbeat()).status).toBe(200);
    await listener.close();
  });

  it('la remise des e-mails est suspendue en maintenance ou en mode sécurisé', async () => {
    const courier = new RecordingCourier();
    let paused = true;
    const w = composeContinuity({
      db,
      clock,
      keyring,
      courier,
      referents: new FakeReferents(),
      audit: new AuditService(db, clock),
      publicUrl: 'http://localhost:4200',
      smtpUrl: undefined,
      mailFrom: 'x@relais.invalid',
      log: silentLogger,
      paused: async () => paused,
    });
    await db.outbox.create({
      data: {
        idempotencyKey: 'p1',
        templateKey: 'x',
        recipient: 'a@exemple.test',
        nextAttemptAt: new Date(0),
      },
    });
    expect(await w.delivery.deliverDue()).toEqual({ accepted: 0, retried: 0, dead: 0 });
    expect((await db.outbox.findFirstOrThrow()).status).toBe('PENDING');
    expect(courier.sent).toHaveLength(0);
    paused = false;
    await w.delivery.deliverDue();
    expect((await db.outbox.findFirstOrThrow()).status).not.toBe('PENDING');
  });
});
