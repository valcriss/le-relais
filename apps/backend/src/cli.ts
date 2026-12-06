// Point d'entrée « relais » (même image que le backend) : sauvegarde, restauration et maintenance.
import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { composeContinuity } from './modules/continuity/compose.js';
import { disabledCourier } from './modules/continuity/infrastructure/courier.js';
import { AuditService } from './modules/identity/application/audit.service.js';
import { composeDirectory } from './modules/referents/compose.js';
import { composeSystem } from './modules/system/compose.js';
import { runCli } from './modules/system/presentation/cli.js';
import { systemClock } from './shared/clock.js';
import { loadKeyring } from './shared/keyring.js';

const config = loadConfig();
const db = createDb(config.databaseUrl);
const audit = new AuditService(db, systemClock);
const keyring = loadKeyring(config.masterKeyFile);
const shared = composeDirectory({ db, clock: systemClock, keyring, audit });
const silent = { info: () => undefined, warn: () => undefined };
// Courrier désactivé : la CLI n'envoie jamais d'e-mail.
const { continuity } = composeContinuity({
  db,
  clock: systemClock,
  keyring,
  courier: disabledCourier,
  referents: shared.directory,
  hook: shared.hook,
  audit,
  publicUrl: new URL(config.publicUrl).origin,
  smtpUrl: undefined,
  mailFrom: config.mailFrom,
  log: silent,
});
const { system, backups } = composeSystem({
  db,
  clock: systemClock,
  keyring,
  audit,
  continuity,
  version: config.version,
  storageDir: config.storageDir,
  backupDir: config.backupDir,
  schedulerIntervalSeconds: config.schedulerIntervalSeconds,
  smtpConfigured: false,
  agentStatus: () => 'unknown',
});
const code = await runCli(process.argv.slice(2), {
  backups,
  system,
  out: (l) => console.log(l),
  err: (l) => console.error(l),
});
await db.$disconnect();
process.exit(code);
