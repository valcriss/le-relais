import { readFileSync } from 'node:fs';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { loadKeyring } from './shared/keyring.js';
import { buildAgentServer } from './modules/agents/presentation/agent-server.js';

const config = loadConfig();
const db = createDb(config.databaseUrl);
const app = await buildApp(config, {
  db,
  keyring: loadKeyring(config.masterKeyFile),
  setupToken: readFileSync(config.setupTokenFile, 'utf8').trim(),
});

// Écoute dédiée aux agents (HTTPS/mTLS) : port distinct de l'API, jamais mélangée à l'interface.
const agentServer =
  config.agentPort > 0
    ? await buildAgentServer({
        agents: app.agentsRuntime.agents,
        broker: app.agentsRuntime.broker,
        tls: await app.agentsRuntime.tls(),
        logLevel: config.logLevel,
        enrollRateLimit: config.authRateLimit,
      })
    : null;

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void Promise.all([app.close(), agentServer?.close()])
      .then(() => db.$disconnect())
      .then(() => process.exit(0));
  });
}

await app.listen({ host: config.host, port: config.port });
await agentServer?.listen({ host: config.host, port: config.agentPort });
