// Point d'entrée du worker (même image que le backend). Les files PostgreSQL arrivent aux lots 4+.
import { loadConfig } from './config.js';

const config = loadConfig();
console.log(JSON.stringify({ level: 'info', msg: 'worker démarré', version: config.version }));

const timer = setInterval(() => undefined, 60_000);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    clearInterval(timer);
    process.exit(0);
  });
}
