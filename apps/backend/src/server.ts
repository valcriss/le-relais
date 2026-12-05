import { readFileSync } from 'node:fs';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { loadKeyring } from './shared/keyring.js';

const config = loadConfig();
const db = createDb(config.databaseUrl);
const app = await buildApp(config, {
  db,
  keyring: loadKeyring(config.masterKeyFile),
  setupToken: readFileSync(config.setupTokenFile, 'utf8').trim(),
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void app
      .close()
      .then(() => db.$disconnect())
      .then(() => process.exit(0));
  });
}

await app.listen({ host: config.host, port: config.port });
