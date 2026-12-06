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
        blocked: () => app.systemRuntime.system.safeMode(),
      })
    : null;

// Planificateur des recettes : dans CE processus, car les ordres aux agents transitent par son courtier en mémoire.
const recipes = app.recipesRuntime;
await recipes.recipes.recover();
let ticking = false;
const scheduler = setInterval(() => {
  if (ticking) return;
  ticking = true;
  recipes
    .tick()
    .catch((e: unknown) =>
      app.log.warn(
        { error: e instanceof Error ? e.message : 'erreur' },
        'passage des recettes en échec',
      ),
    )
    .then(() => app.systemRuntime.backups.tick())
    .catch((e: unknown) =>
      app.log.warn(
        { error: e instanceof Error ? e.message : 'erreur' },
        'sauvegarde automatique en échec',
      ),
    )
    .finally(() => (ticking = false));
}, config.schedulerIntervalSeconds * 1000);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    clearInterval(scheduler);
    void Promise.all([app.close(), agentServer?.close()])
      .then(() => db.$disconnect())
      .then(() => process.exit(0));
  });
}

await app.listen({ host: config.host, port: config.port });
await agentServer?.listen({ host: config.host, port: config.agentPort });
