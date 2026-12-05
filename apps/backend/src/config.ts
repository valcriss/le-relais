import { readFileSync } from 'node:fs';

export interface Config {
  host: string;
  port: number;
  logLevel: string;
  version: string;
  databaseUrl: string;
  publicUrl: string;
  cookieSecure: boolean;
  masterKeyFile: string;
  setupTokenFile: string;
}

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

/** Secret fourni soit directement (développement), soit par fichier (déploiement). */
function fromEnvOrFile(env: NodeJS.ProcessEnv, name: string): string {
  const file = env[`${name}_FILE`];
  return file ? readFileSync(file, 'utf8').trim() : required(env, name);
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`${name} est requis`);
  return v;
}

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
  const publicUrl = required(env, 'RELAIS_PUBLIC_URL');
  try {
    new URL(publicUrl);
  } catch {
    throw new Error('RELAIS_PUBLIC_URL invalide');
  }
  return {
    host: env['HOST'] ?? '0.0.0.0',
    port,
    logLevel,
    version: env['RELAIS_VERSION'] ?? '0.0.0-dev',
    databaseUrl: fromEnvOrFile(env, 'DATABASE_URL'),
    publicUrl,
    cookieSecure: env['RELAIS_COOKIE_SECURE'] !== 'false',
    masterKeyFile: required(env, 'RELAIS_MASTER_KEY_FILE'),
    setupTokenFile: required(env, 'RELAIS_SETUP_TOKEN_FILE'),
  };
}
