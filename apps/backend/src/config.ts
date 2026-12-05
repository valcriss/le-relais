export interface Config {
  host: string;
  port: number;
  logLevel: string;
  version: string;
}

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

/** Lit et valide la configuration depuis l'environnement. Échoue vite en cas de valeur invalide. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env['PORT'] ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT invalide');
  }
  const logLevel = env['RELAIS_LOG_LEVEL'] ?? 'info';
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new Error('RELAIS_LOG_LEVEL invalide');
  }
  return {
    host: env['HOST'] ?? '0.0.0.0',
    port,
    logLevel,
    version: env['RELAIS_VERSION'] ?? '0.0.0-dev',
  };
}
