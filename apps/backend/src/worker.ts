// Worker (même image que le backend) : scheduler de continuité et remise des e-mails.
// Un seul worker agit à la fois sur le plan réel (verrou consultatif en base) ; les simulations n'en dépendent pas.
import { randomUUID } from 'node:crypto';
import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { AuditService } from './modules/identity/application/audit.service.js';
import { composeDirectory } from './modules/referents/compose.js';
import { composeContinuity } from './modules/continuity/compose.js';
import { disabledCourier, smtpCourier } from './modules/continuity/infrastructure/courier.js';
import { SystemService } from './modules/system/application/system.service.js';
import { systemClock } from './shared/clock.js';
import { loadKeyring } from './shared/keyring.js';

const config = loadConfig();
const db = createDb(config.databaseUrl);
const log = {
  info: (o: Record<string, unknown>, msg?: string) =>
    console.log(JSON.stringify({ level: 'info', msg, ...o })),
  warn: (o: Record<string, unknown>, msg?: string) =>
    console.warn(JSON.stringify({ level: 'warn', msg, ...o })),
};
const audit = new AuditService(db, systemClock);
const keyring = loadKeyring(config.masterKeyFile);
const shared = composeDirectory({ db, clock: systemClock, keyring, audit });
const lazy: { system?: SystemService } = {};
const { continuity, delivery } = composeContinuity({
  db,
  clock: systemClock,
  keyring,
  courier: config.smtpUrl ? smtpCourier(config.smtpUrl, config.mailFrom) : disabledCourier,
  referents: shared.directory,
  hook: shared.hook,
  audit,
  publicUrl: new URL(config.publicUrl).origin,
  smtpUrl: config.smtpUrl,
  mailFrom: config.mailFrom,
  log,
  paused: async () => (await lazy.system?.restricted()) ?? false,
});
lazy.system = new SystemService(db, systemClock, keyring, audit, continuity);

let running = false;
async function cycle(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await lazy.system?.touchScheduler();
    const tick = await continuity.tick();
    const report = await delivery.deliverDue();
    log.info({ tick: tick.action, ...report }, 'passage du worker');
  } catch (e) {
    log.warn(
      { error: e instanceof Error ? e.message : 'erreur', id: randomUUID() },
      'passage du worker en échec',
    );
  } finally {
    running = false;
  }
}

log.info(
  { version: config.version, intervalSeconds: config.schedulerIntervalSeconds },
  'worker démarré',
);
const timer = setInterval(() => void cycle(), config.schedulerIntervalSeconds * 1000);
void cycle();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    clearInterval(timer);
    void db.$disconnect().then(() => process.exit(0));
  });
}
