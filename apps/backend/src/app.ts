import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { AppError } from './shared/errors.js';
import { type Clock, systemClock } from './shared/clock.js';
import type { Keyring } from './shared/keyring.js';
import { registerHealthRoutes } from './modules/health/presentation/routes.js';
import { AuditService } from './modules/identity/application/audit.service.js';
import { AuthService } from './modules/identity/application/auth.service.js';
import { LockdownService } from './modules/identity/application/lockdown.service.js';
import { LoginHistoryService } from './modules/identity/application/login-history.service.js';
import { PasskeyService } from './modules/identity/application/passkey.service.js';
import { RecoveryCodeService } from './modules/identity/application/recovery-code.service.js';
import { SessionService } from './modules/identity/application/session.service.js';
import { SetupService } from './modules/identity/application/setup.service.js';
import {
  type PasswordHasher,
  argon2Hasher,
} from './modules/identity/infrastructure/password-hasher.js';
import {
  type Mailer,
  disabledMailer,
  smtpMailer,
} from './modules/identity/infrastructure/mailer.js';
import { WebAuthn } from './modules/identity/infrastructure/webauthn.js';
import {
  SESSION_COOKIE_PLAIN,
  SESSION_COOKIE_SECURE,
} from './modules/identity/presentation/guards.js';
import { AccessService } from './modules/folders/application/access.service.js';
import { ContactService } from './modules/folders/application/contact.service.js';
import { DocumentService } from './modules/folders/application/document.service.js';
import { FolderService } from './modules/folders/application/folder.service.js';
import { GrantService } from './modules/folders/application/grant.service.js';
import { ProcedureService } from './modules/folders/application/procedure.service.js';
import { FileStore } from './modules/folders/infrastructure/file-store.js';
import { registerFolderRoutes } from './modules/folders/presentation/routes.js';
import { composeContinuity } from './modules/continuity/compose.js';
import { composeSystem, type SystemRuntime } from './modules/system/compose.js';
import { registerSystemRoutes } from './modules/system/presentation/routes.js';
import { type ReferentDirectory } from './modules/continuity/application/ports.js';
import type { TxtResolver } from './modules/continuity/application/notification.service.js';
import {
  type Courier,
  disabledCourier,
  smtpCourier,
} from './modules/continuity/infrastructure/courier.js';
import { registerReferentRoutes } from './modules/referents/presentation/routes.js';
import { composeDirectory, composeReferents } from './modules/referents/compose.js';
import { composeAgents, type AgentsRuntime } from './modules/agents/compose.js';
import { registerAgentRoutes } from './modules/agents/presentation/routes.js';
import { composeRecipes, type RecipesRuntime } from './modules/recipes/compose.js';
import type { AgentOpsPort } from './modules/recipes/application/agent-ops.js';
import { registerRecipeRoutes } from './modules/recipes/presentation/routes.js';
import { registerContinuityRoutes } from './modules/continuity/presentation/routes.js';
import { registerIdentityRoutes } from './modules/identity/presentation/routes.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** Services de la plateforme d'agents : l'écoute mTLS (autre port) les réutilise. */
    agentsRuntime: AgentsRuntime;
    /** Recettes, exécutions et archives (lot 7) : le planificateur du processus console les réutilise. */
    recipesRuntime: RecipesRuntime;
    /** Sauvegardes, supervision et maintenance (lot 8) : le serveur et la CLI les réutilisent. */
    systemRuntime: SystemRuntime;
    /** Routes déclarées (méthode, URL) : permet de vérifier que TOUTE route est protégée par défaut. */
    routeTable: { method: string; url: string; guarded: boolean }[];
  }
}

export interface AppDeps {
  /** Flux des journaux (tests : vérifier qu'aucun secret n'y figure). */
  logStream?: { write(chunk: string): void };
  db: Db;
  keyring: Keyring;
  setupToken: string;
  clock?: Clock;
  hasher?: PasswordHasher;
  /** Transport e-mail ; par défaut SMTP explicite (RELAIS_SMTP_URL) ou désactivé. Jamais de repli réel. */
  mailer?: Mailer;
  /** Transport des e-mails de continuité (HTML, destinataire unique) ; par défaut SMTP explicite ou désactivé. */
  courier?: Courier;
  /** Adresses des personnes de confiance (lot 5) ; par défaut aucune. */
  referents?: ReferentDirectory;
  /** Résolveur DNS du diagnostic (injectable en test). */
  resolver?: TxtResolver;
  /** Transport des ordres de sauvegarde (tests) ; par défaut le courtier d'agents. Jamais de repli réel. */
  ops?: AgentOpsPort;
}

const CORRELATION = /^[A-Za-z0-9-]{8,64}$/;

/** Construit l'application Fastify (sans écouter) pour permettre les tests par injection. */
export async function buildApp(config: Config, deps: AppDeps): Promise<FastifyInstance> {
  const clock = deps.clock ?? systemClock;
  const hasher = deps.hasher ?? argon2Hasher;
  const app = Fastify({
    logger: {
      level: config.logLevel,
      // Aucun secret, cookie ni jeton dans les journaux.
      ...(deps.logStream ? { stream: deps.logStream } : {}),
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        'req.headers["x-csrf-token"]',
      ],
    },
    genReqId: (req) => {
      const h = req.headers['x-correlation-id'];
      return typeof h === 'string' && CORRELATION.test(h) ? h : randomUUID();
    },
    requestIdHeader: false,
    // Les champs inconnus doivent être REFUSÉS (additionalProperties: false), pas supprimés en silence.
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } },
  });
  const routeTable: { method: string; url: string; guarded: boolean }[] = [];
  app.decorate('routeTable', routeTable);
  app.addHook('onRoute', (r) => {
    for (const method of [r.method].flat()) {
      const hooks = [r.onRequest, r.preValidation, r.preHandler].flat().filter(Boolean);
      if (method !== 'HEAD' && method !== 'OPTIONS')
        routeTable.push({ method, url: r.url, guarded: hooks.length > 0 });
    }
  });
  // API JSON uniquement : text/plain et formulaires (requêtes « simples » inter-origines) sont refusés en 415.
  app.removeContentTypeParser(['text/plain']);

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-correlation-id', req.id);
  });

  app.setErrorHandler((err, req, reply) => {
    const correlationId = req.id;
    if (err instanceof AppError) {
      return reply.code(err.status).send({ code: err.code, message: err.message, correlationId });
    }
    const e = err as { validation?: unknown; statusCode?: number };
    if (e.validation) {
      return reply
        .code(422)
        .send({ code: 'validation_error', message: 'Requête invalide.', correlationId });
    }
    if (e.statusCode === 429) {
      return reply.code(429).send({
        code: 'too_many_attempts',
        message: 'Trop de requêtes, réessayez plus tard.',
        correlationId,
      });
    }
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply
        .code(e.statusCode)
        .send({ code: 'bad_request', message: 'Requête invalide.', correlationId });
    }
    req.log.error({ err }, 'erreur interne');
    return reply
      .code(500)
      .send({ code: 'internal_error', message: 'Erreur interne.', correlationId });
  });
  app.setNotFoundHandler((req, reply) =>
    reply
      .code(404)
      .send({ code: 'not_found', message: 'Ressource introuvable.', correlationId: req.id }),
  );

  await app.register(helmet);
  await app.register(cookie);
  await app.register(rateLimit, { global: true, max: config.apiRateLimit, timeWindow: '1 minute' });
  registerHealthRoutes(app, config);

  const sessions = new SessionService(deps.db, deps.keyring, clock);
  const audit = new AuditService(deps.db, clock);
  const origin = new URL(config.publicUrl).origin;
  const mailer =
    deps.mailer ?? (config.smtpUrl ? smtpMailer(config.smtpUrl, config.mailFrom) : disabledMailer);
  const webauthn = new WebAuthn({
    rpId: config.webauthnRpId,
    rpName: config.webauthnRpName,
    origin,
  });
  const passkeys = new PasskeyService(deps.db, webauthn, sessions, audit, clock);
  const recoveryCodes = new RecoveryCodeService(deps.db, deps.keyring, audit);
  const history = new LoginHistoryService(deps.db, clock, mailer, audit);
  const lockdown = new LockdownService(deps.db, clock, sessions, audit);
  const auth = new AuthService(
    deps.db,
    deps.keyring,
    clock,
    hasher,
    sessions,
    audit,
    passkeys,
    history,
  );
  const setup = new SetupService(
    deps.db,
    deps.keyring,
    clock,
    hasher,
    sessions,
    audit,
    deps.setupToken,
    passkeys,
    recoveryCodes,
    history,
    auth,
  );
  registerIdentityRoutes(app, {
    auth,
    setup,
    audit,
    passkeys,
    recoveryCodes,
    history,
    lockdown,
    sessions,
    cookieSecure: config.cookieSecure,
    authRateLimit: config.authRateLimit,
    cookieName: config.cookieSecure ? SESSION_COOKIE_SECURE : SESSION_COOKIE_PLAIN,
    publicOrigin: origin,
  });
  const files = new FileStore(config.storageDir, deps.keyring);
  const access = new AccessService(deps.db);
  const folderServices = {
    access,
    folders: new FolderService(deps.db, clock, access, audit, files),
    procedures: new ProcedureService(deps.db, access, audit),
    contacts: new ContactService(deps.db, access, audit),
    documents: new DocumentService(deps.db, access, audit, files, config.maxUploadBytes),
  };
  registerFolderRoutes(app, {
    ...folderServices,
    grants: new GrantService(deps.db, access, audit),
    sessions,
    cookieName: config.cookieSecure ? SESSION_COOKIE_SECURE : SESSION_COOKIE_PLAIN,
    publicOrigin: origin,
  });
  const courier =
    deps.courier ??
    (config.smtpUrl ? smtpCourier(config.smtpUrl, config.mailFrom) : disabledCourier);
  const shared = composeDirectory({ db: deps.db, clock, keyring: deps.keyring, audit });
  // Maintenance ou mode sécurisé : suspend e-mails, référents, partages et recettes (système créé plus bas).
  const lazy: { system?: SystemRuntime } = {};
  const restricted = async (): Promise<boolean> =>
    (await lazy.system?.system.restricted()) ?? false;
  const continuity = composeContinuity({
    db: deps.db,
    clock,
    keyring: deps.keyring,
    courier,
    referents: deps.referents ?? shared.directory,
    hook: shared.hook,
    audit,
    publicUrl: origin,
    smtpUrl: config.smtpUrl,
    mailFrom: config.mailFrom,
    log: app.log,
    paused: restricted,
    ...(deps.resolver ? { resolver: deps.resolver } : {}),
  });
  registerContinuityRoutes(app, {
    continuity: continuity.continuity,
    notifications: continuity.notifications,
    templates: continuity.templates,
    simulations: continuity.simulations,
    publicRateLimit: config.authRateLimit,
    sessions,
    cookieName: config.cookieSecure ? SESSION_COOKIE_SECURE : SESSION_COOKIE_PLAIN,
    publicOrigin: origin,
  });
  const referents = composeReferents(
    {
      db: deps.db,
      clock,
      keyring: deps.keyring,
      courier,
      audit,
      lockedDown: async () => (await lockdown.isActive()) || (await restricted()),
      maxExportBytes: config.maxExportBytes,
    },
    folderServices,
    shared,
  );
  registerReferentRoutes(app, {
    ...referents,
    cookieSecure: config.cookieSecure,
    publicRateLimit: config.authRateLimit,
    sessions,
    cookieName: config.cookieSecure ? SESSION_COOKIE_SECURE : SESSION_COOKIE_PLAIN,
    publicOrigin: origin,
  });
  const agentsRuntime = composeAgents({
    db: deps.db,
    clock,
    keyring: deps.keyring,
    audit,
    access,
    agentUrl: config.agentUrl,
    agentHosts: config.agentHosts,
  });
  app.decorate('agentsRuntime', agentsRuntime);
  registerAgentRoutes(app, {
    agents: agentsRuntime.agents,
    sources: agentsRuntime.sources,
    broker: agentsRuntime.broker,
    referentAccess: referents.access,
    cookieSecure: config.cookieSecure,
    sessions,
    cookieName: config.cookieSecure ? SESSION_COOKIE_SECURE : SESSION_COOKIE_PLAIN,
    publicOrigin: origin,
  });
  const recipesRuntime = composeRecipes({
    db: deps.db,
    clock,
    keyring: deps.keyring,
    audit,
    agents: agentsRuntime.agents,
    broker: agentsRuntime.broker,
    publicOrigin: origin,
    lockedDown: async () => (await lockdown.isActive()) || (await restricted()),
    ...(deps.ops ? { ops: deps.ops } : {}),
  });
  app.decorate('recipesRuntime', recipesRuntime);
  registerRecipeRoutes(app, {
    recipes: recipesRuntime.recipes,
    archives: recipesRuntime.archives,
    shares: recipesRuntime.shares,
    publicRateLimit: config.authRateLimit,
    sessions,
    cookieName: config.cookieSecure ? SESSION_COOKIE_SECURE : SESSION_COOKIE_PLAIN,
    publicOrigin: origin,
  });
  const systemRuntime = composeSystem({
    db: deps.db,
    clock,
    keyring: deps.keyring,
    audit,
    continuity: continuity.continuity,
    version: config.version,
    storageDir: config.storageDir,
    backupDir: config.backupDir,
    schedulerIntervalSeconds: config.schedulerIntervalSeconds,
    smtpConfigured: !!config.smtpUrl,
    agentStatus: (a) => agentsRuntime.agents.statusOf(a),
  });
  lazy.system = systemRuntime;
  app.decorate('systemRuntime', systemRuntime);
  registerSystemRoutes(app, {
    system: systemRuntime.system,
    backups: systemRuntime.backups,
    health: systemRuntime.health,
    backupDir: config.backupDir,
    metricsToken: config.metricsToken,
    sessions,
    cookieName: config.cookieSecure ? SESSION_COOKIE_SECURE : SESSION_COOKIE_PLAIN,
    publicOrigin: origin,
  });
  return app;
}
