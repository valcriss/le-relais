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
  /** Identifiant de partie de confiance WebAuthn (domaine). Les Passkeys y sont liées définitivement. */
  webauthnRpId: string;
  webauthnRpName: string;
  /** Transport SMTP explicite ; absent = aucun e-mail envoyé (jamais de repli vers un serveur réel). */
  smtpUrl: string | undefined;
  mailFrom: string;
  /** Requêtes par minute et par IP sur les routes d'authentification (défaut 10, ADR 0014). */
  authRateLimit: number;
  /** Requêtes API par minute et par adresse (toutes routes) ; 300 par défaut. */
  apiRateLimit: number;
  /** Période du scheduler de continuité (worker), en secondes ; 300 par défaut. */
  schedulerIntervalSeconds: number;
  /** Répertoire des documents internes chiffrés (volume dédié, hors webroot). */
  storageDir: string;
  /** Taille maximale d'un document déposé, en octets. */
  maxUploadBytes: number;
  maxExportBytes: number;
  /** Port de l'écoute HTTPS/mTLS des agents ; 0 = désactivée. */
  agentPort: number;
  /** URL publique de l'écoute des agents (communiquée à l'enrôlement). */
  agentUrl: string;
  /** Noms (DNS ou IP) inscrits au certificat serveur de l'écoute des agents. */
  agentHosts: string[];
  /** Répertoire des sauvegardes chiffrées (volume dédié, distinct des documents). */
  backupDir: string;
  /** Jeton d'accès de /metrics (supervision) ; absent = point d'accès désactivé. */
  metricsToken: string | undefined;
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
  const authRateLimit = Number(env['RELAIS_AUTH_RATE_LIMIT'] ?? '10');
  if (!Number.isInteger(authRateLimit) || authRateLimit < 1) {
    throw new Error('RELAIS_AUTH_RATE_LIMIT invalide');
  }
  const apiRateLimit = Number(env['RELAIS_API_RATE_LIMIT'] ?? '300');
  if (!Number.isInteger(apiRateLimit) || apiRateLimit < 1) {
    throw new Error('RELAIS_API_RATE_LIMIT invalide');
  }
  const schedulerIntervalSeconds = Number(env['RELAIS_SCHEDULER_INTERVAL_SECONDS'] ?? '300');
  if (
    !Number.isInteger(schedulerIntervalSeconds) ||
    schedulerIntervalSeconds < 5 ||
    schedulerIntervalSeconds > 3600
  ) {
    throw new Error('RELAIS_SCHEDULER_INTERVAL_SECONDS invalide');
  }
  const maxUploadMb = Number(env['RELAIS_MAX_UPLOAD_MB'] ?? '100');
  if (!Number.isInteger(maxUploadMb) || maxUploadMb < 1 || maxUploadMb > 10_240) {
    throw new Error('RELAIS_MAX_UPLOAD_MB invalide');
  }
  const maxExportMb = Number(env['RELAIS_MAX_EXPORT_MB'] ?? '256');
  if (!Number.isInteger(maxExportMb) || maxExportMb < 1 || maxExportMb > 2048) {
    throw new Error('RELAIS_MAX_EXPORT_MB invalide');
  }
  const agentPort = Number(env['RELAIS_AGENT_PORT'] ?? '8443');
  if (!Number.isInteger(agentPort) || agentPort < 0 || agentPort > 65535) {
    throw new Error('RELAIS_AGENT_PORT invalide');
  }
  const agentUrl =
    env['RELAIS_AGENT_URL'] || `https://${new URL(publicUrl).hostname}:${agentPort || 8443}`;
  let agentHost: string;
  try {
    agentHost = new URL(agentUrl).hostname;
  } catch {
    throw new Error('RELAIS_AGENT_URL invalide');
  }
  const agentHosts = [
    ...new Set([
      agentHost.replace(/^\[|\]$/g, ''),
      ...(env['RELAIS_AGENT_HOSTS'] ?? '')
        .split(',')
        .map((h) => h.trim())
        .filter(Boolean),
    ]),
  ];
  const smtpUrl =
    env['RELAIS_SMTP_URL_FILE'] || env['RELAIS_SMTP_URL']
      ? fromEnvOrFile(env, 'RELAIS_SMTP_URL')
      : undefined;
  const metricsToken =
    env['RELAIS_METRICS_TOKEN_FILE'] || env['RELAIS_METRICS_TOKEN']
      ? fromEnvOrFile(env, 'RELAIS_METRICS_TOKEN')
      : undefined;
  if (metricsToken !== undefined && metricsToken.length < 24) {
    throw new Error('RELAIS_METRICS_TOKEN invalide (24 caractères minimum)');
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
    // À fixer explicitement avant production (ADR 0014) ; par défaut, le nom d'hôte de l'URL publique.
    webauthnRpId: env['RELAIS_WEBAUTHN_RP_ID'] || new URL(publicUrl).hostname,
    webauthnRpName: env['RELAIS_WEBAUTHN_RP_NAME'] || 'Le Relais',
    smtpUrl,
    mailFrom: env['RELAIS_MAIL_FROM'] ?? 'Le Relais <securite@relais.invalid>',
    authRateLimit,
    apiRateLimit,
    schedulerIntervalSeconds,
    storageDir: env['RELAIS_STORAGE_DIR'] || '/var/lib/relais/files',
    maxUploadBytes: maxUploadMb * 1024 * 1024,
    maxExportBytes: maxExportMb * 1024 * 1024,
    agentPort,
    agentUrl,
    agentHosts,
    backupDir: env['RELAIS_BACKUP_DIR'] || '/var/lib/relais/backups',
    metricsToken,
  };
}
