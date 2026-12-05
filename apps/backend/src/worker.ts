// Point d'entrée du worker (même image que le backend). Les files PostgreSQL arrivent aux lots 4+.
const version = process.env['RELAIS_VERSION'] ?? '0.0.0-dev';
console.log(JSON.stringify({ level: 'info', msg: 'worker démarré', version }));

const timer = setInterval(() => undefined, 60_000);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    clearInterval(timer);
    process.exit(0);
  });
}
