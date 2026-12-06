/**
 * Serveur backend RÉSERVÉ aux tests E2E (jamais embarqué : hors de src/, absent de l'image).
 * Base de test, horloge pilotable, SMTP vers Mailpit uniquement. Les routes /__e2e/* n'existent que dans
 * ce processus et ne sont pas atteignables depuis le navigateur (le proxy de la SPA ne relaie que /api).
 */
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import { createDb } from '../src/db.js';
import { buildAgentServer } from '../src/modules/agents/presentation/agent-server.js';
import { composeContinuity } from '../src/modules/continuity/compose.js';
import { smtpCourier } from '../src/modules/continuity/infrastructure/courier.js';
import { AuditService } from '../src/modules/identity/application/audit.service.js';
import { smtpMailer } from '../src/modules/identity/infrastructure/mailer.js';
import { composeDirectory } from '../src/modules/referents/compose.js';
import type { Clock } from '../src/shared/clock.js';
import { Keyring } from '../src/shared/keyring.js';

const env = process.env;
const dbUrl = env['TEST_DATABASE_URL'] ?? '';
if (!new URL(dbUrl).pathname.slice(1).includes('test')) {
  throw new Error('E2E : TEST_DATABASE_URL doit désigner une base dont le nom contient « test ».');
}
const smtp = env['MAILPIT_SMTP_URL'] ?? 'smtp://127.0.0.1:51025';
if (!/^smtp:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(smtp)) {
  throw new Error('E2E : le transport SMTP doit viser Mailpit en boucle locale.');
}
const publicUrl = env['E2E_PUBLIC_URL'] ?? 'http://localhost:4300';
const port = Number(env['E2E_BACKEND_PORT'] ?? '3100');
const agentPort = Number(env['E2E_AGENT_PORT'] ?? '3143');
export const E2E_SETUP_TOKEN = 'jeton-installation-e2e-synthetique';

execSync('pnpm exec prisma migrate deploy', {
  env: { ...env, DATABASE_URL: dbUrl },
  stdio: 'pipe',
});

class OffsetClock implements Clock {
  offsetMs = 0;
  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }
}

const clock = new OffsetClock();
const db = createDb(dbUrl);
const config: Config = {
  host: '127.0.0.1',
  port,
  logLevel: 'warn',
  version: 'e2e',
  databaseUrl: dbUrl,
  publicUrl,
  cookieSecure: false,
  masterKeyFile: '',
  setupTokenFile: '',
  webauthnRpId: new URL(publicUrl).hostname,
  webauthnRpName: 'Le Relais (E2E)',
  smtpUrl: smtp,
  mailFrom: 'Le Relais <e2e@relais.invalid>',
  authRateLimit: 1000,
  // Les parcours E2E enchaînent des centaines de requêtes depuis une seule adresse.
  apiRateLimit: 100_000,
  schedulerIntervalSeconds: 300,
  storageDir: join(tmpdir(), 'relais-e2e-files'),
  backupDir: join(tmpdir(), 'relais-e2e-backups'),
  metricsToken: undefined,
  maxUploadBytes: 5 * 1024 * 1024,
  maxExportBytes: 20 * 1024 * 1024,
  agentPort,
  agentUrl: `https://localhost:${agentPort}`,
  agentHosts: ['localhost', '127.0.0.1'],
};
const keyring = new Keyring(randomBytes(32));
const app = await buildApp(config, {
  db,
  keyring,
  setupToken: E2E_SETUP_TOKEN,
  clock,
  mailer: smtpMailer(smtp, config.mailFrom),
});

// Un passage du worker (scheduler + remise des e-mails) à la demande, sur l'horloge pilotable : mêmes services que la production.
const audit = new AuditService(db, clock);
const shared = composeDirectory({ db, clock, keyring, audit });
const worker = composeContinuity({
  db,
  clock,
  keyring,
  courier: smtpCourier(smtp, config.mailFrom),
  referents: shared.directory,
  hook: shared.hook,
  audit,
  publicUrl: new URL(publicUrl).origin,
  smtpUrl: smtp,
  mailFrom: config.mailFrom,
  log: { info: () => undefined, warn: () => undefined },
});
// Écoute mTLS des agents (loopback uniquement). Reconstruite après une remise à zéro : l'autorité interne
// est recréée avec la base, le certificat serveur en mémoire doit suivre.
let agentServer: Awaited<ReturnType<typeof buildAgentServer>> | undefined;
async function startAgentServer(): Promise<void> {
  await agentServer?.close();
  agentServer = await buildAgentServer({
    agents: app.agentsRuntime.agents,
    broker: app.agentsRuntime.broker,
    tls: await app.agentsRuntime.tls(),
    logLevel: 'warn',
    enrollRateLimit: 1000,
    blocked: () => app.systemRuntime.system.safeMode(),
  });
  await agentServer.listen({ host: '127.0.0.1', port: agentPort });
}
app.post('/__e2e/tick', async () => {
  const tick = await worker.continuity.tick();
  const report = await worker.delivery.deliverDue();
  return { action: tick.action, ...report };
});
app.post('/__e2e/reset', async () => {
  await db.$executeRawUnsafe(
    'TRUNCATE "Session","RecoveryCode","Passkey","LoginEvent","Owner","AuditEvent","Folder","TrustedUser","Contact","ContinuitySettings","Activation","ConfirmationToken","NotificationTemplate","Outbox","TestAddress","Simulation","Agent","AgentAuthority","Destination","Recipe","Job","Archive","ShareLink","SystemState" CASCADE',
  );
  // Les sauvegardes sont des fichiers : elles ne suivent pas le TRUNCATE.
  await rm(config.backupDir, { recursive: true, force: true });
  clock.offsetMs = 0;
  await startAgentServer();
  return { ok: true };
});
app.post<{ Body: { ms: number } }>('/__e2e/advance', async (req) => {
  clock.offsetMs += Number(req.body.ms);
  return { now: clock.now().toISOString() };
});
app.get('/__e2e/time', async () => ({ now: clock.now().getTime() }));
app.get('/__e2e/state', async () => ({
  owners: await db.owner.count(),
  completeOwners: await db.owner.count({ where: { setupComplete: true } }),
  passkeys: await db.passkey.count(),
  recoveryCodes: await db.recoveryCode.count({ where: { usedAt: null } }),
  audit: (await db.auditEvent.findMany({ orderBy: { at: 'asc' } })).map(
    (e) => `${e.type}:${e.result}`,
  ),
}));

await app.listen({ host: '127.0.0.1', port });
// Le trousseau de ce processus est aléatoire : une autorité scellée par un lancement précédent est illisible.
await db.$executeRawUnsafe('TRUNCATE "Agent","AgentAuthority" CASCADE');
await startAgentServer();
