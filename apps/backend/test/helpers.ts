import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import { createDb, type Db } from '../src/db.js';
import { generateRecoveryCode } from '../src/modules/identity/domain/recovery-code.js';
import type { PasswordHasher } from '../src/modules/identity/infrastructure/password-hasher.js';
import { newTotpSecret, totpCodeAt } from '../src/modules/identity/infrastructure/totp.js';
import { TOTP_CONTEXT } from '../src/modules/identity/application/auth.service.js';
import type { Mailer, MailMessage } from '../src/modules/identity/infrastructure/mailer.js';
import type { Clock } from '../src/shared/clock.js';
import { Keyring } from '../src/shared/keyring.js';
import { composeContinuity } from '../src/modules/continuity/compose.js';
import { silentLogger } from '../src/modules/continuity/application/ports.js';
import { AuditService } from '../src/modules/identity/application/audit.service.js';
import type { Courier, Outgoing } from '../src/modules/continuity/infrastructure/courier.js';
import type {
  ActivationHook,
  ReferentDirectory,
} from '../src/modules/continuity/application/ports.js';
import type { TxtResolver } from '../src/modules/continuity/application/notification.service.js';
import type { AgentOpsPort } from '../src/modules/recipes/application/agent-ops.js';

export const TEST_URL =
  process.env['TEST_DATABASE_URL'] ?? 'postgresql://postgres@127.0.0.1:55432/relais_test';
export const SETUP_TOKEN = 'jeton-setup-de-test';
export const PASSWORD = 'un mot de passe de test solide';
export const EMAIL = 'proprietaire@exemple.test';
export const ORIGIN = 'http://localhost:4200';

export const config: Config = {
  host: '127.0.0.1',
  port: 0,
  logLevel: 'silent',
  version: '9.9.9',
  databaseUrl: TEST_URL,
  publicUrl: ORIGIN,
  cookieSecure: true,
  masterKeyFile: '/dev/null',
  setupTokenFile: '/dev/null',
  webauthnRpId: 'localhost',
  webauthnRpName: 'Le Relais (test)',
  smtpUrl: undefined,
  mailFrom: 'Le Relais <test@relais.invalid>',
  authRateLimit: 10,
  apiRateLimit: 300,
  schedulerIntervalSeconds: 300,
  storageDir: join(tmpdir(), 'relais-test-files'),
  maxUploadBytes: 1024 * 1024,
  maxExportBytes: 64 * 1024 * 1024,
  agentPort: 0,
  agentUrl: 'https://localhost:8443',
  agentHosts: ['localhost', '127.0.0.1'],
  backupDir: join(tmpdir(), 'relais-test-backups'),
  metricsToken: undefined,
};

export const keyring = new Keyring(Buffer.alloc(32, 7));

/** Hacheur rapide réservé aux tests (l'implémentation Argon2id a ses propres tests). */
export const fastHasher: PasswordHasher = {
  hash: async (p) => `fast:${createHash('sha256').update(p).digest('hex')}`,
  verify: async (h, p) => h === `fast:${createHash('sha256').update(p).digest('hex')}`,
};

export class FakeClock implements Clock {
  constructor(private t = new Date('2026-12-05T10:00:00.000Z')) {}
  now(): Date {
    return new Date(this.t);
  }
  advance(ms: number): void {
    this.t = new Date(this.t.getTime() + ms);
  }
  set(d: Date): void {
    this.t = new Date(d);
  }
}

/** Transport de test : enregistre les messages en mémoire, ne joint jamais un destinataire réel. */
export class RecordingMailer implements Mailer {
  readonly enabled = true;
  readonly sent: MailMessage[] = [];
  failNext = false;
  async send(m: MailMessage): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('smtp_down');
    }
    this.sent.push(m);
  }
}

/** Courier de test : enregistre les messages, simule pannes et refus ; ne joint jamais un destinataire réel. */
export class RecordingCourier implements Courier {
  enabled = true;
  readonly sent: Outgoing[] = [];
  failNext = 0;
  failFor = new Set<string>();
  async deliver(m: Outgoing): Promise<void> {
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw new Error('smtp_down');
    }
    if (this.failFor.has(m.to)) throw new Error('smtp_rejected');
    this.sent.push(m);
  }
}

export class FakeReferents implements ReferentDirectory {
  people: { email: string; firstName: string }[] = [];
  revoked = 0;
  tokens = new Map<string, string>();
  async known() {
    return this.people.map((p) => p.email);
  }
  async accessToken(email: string) {
    return this.tokens.get(email) ?? null;
  }
  async addresses() {
    return this.people;
  }
  async revokeAll() {
    this.revoked += 1;
  }
}

export const db: Db = createDb(TEST_URL);

/** Services de continuité câblés sur la base de test (tick, remise) pour piloter le scheduler sans HTTP. */
export function makeContinuity(
  clock: Clock,
  courier: Courier,
  referents: ReferentDirectory = new FakeReferents(),
  resolver?: TxtResolver,
  hook?: ActivationHook,
) {
  return composeContinuity({
    db,
    clock,
    keyring,
    courier,
    referents,
    audit: new AuditService(db, clock),
    publicUrl: ORIGIN,
    smtpUrl: undefined,
    mailFrom: config.mailFrom,
    log: silentLogger,
    ...(resolver ? { resolver } : {}),
    ...(hook ? { hook } : {}),
  });
}

export async function resetDb(): Promise<void> {
  // TRUNCATE ne déclenche pas le verrou d'ajout seul de l'audit (réservé à la remise à zéro des tests).
  await db.$executeRawUnsafe(
    'TRUNCATE "Session","RecoveryCode","Passkey","LoginEvent","Owner","AuditEvent","Folder","TrustedUser","Contact","ContinuitySettings","Activation","ConfirmationToken","NotificationTemplate","Outbox","TestAddress","Simulation","Agent","AgentAuthority","SystemState" CASCADE',
  );
}

export async function makeApp(
  clock = new FakeClock(),
  overrides: Partial<Config> = {},
  mailer: Mailer = new RecordingMailer(),
  extra: {
    courier?: Courier;
    referents?: ReferentDirectory;
    resolver?: TxtResolver;
    ops?: AgentOpsPort;
    logStream?: { write(chunk: string): void };
  } = {},
): Promise<{ app: FastifyInstance; clock: FakeClock }> {
  const app = await buildApp(
    { ...config, ...overrides },
    {
      db,
      keyring,
      setupToken: SETUP_TOKEN,
      clock,
      hasher: fastHasher,
      mailer,
      ...extra,
    },
  );
  return { app, clock };
}

export interface SeededOwner {
  id: string;
  totpSecret: string;
  recoveryCodes: string[];
}

/** Propriétaire opérationnel (setup terminé) pour les tests de connexion. */
export async function seedOwner(): Promise<SeededOwner> {
  const totpSecret = newTotpSecret();
  const recoveryCodes = Array.from({ length: 3 }, generateRecoveryCode);
  const owner = await db.owner.create({
    data: {
      email: EMAIL,
      firstName: 'Camille',
      lastName: 'Exemple',
      passwordHash: await fastHasher.hash(PASSWORD),
      totpSecretEnc: keyring.seal(totpSecret, TOTP_CONTEXT),
      totpConfirmedAt: new Date(),
      setupComplete: true,
      recoveryCodes: {
        create: recoveryCodes.map((c) => ({
          codeHash: keyring.hash('recovery', c.replaceAll('-', '')),
        })),
      },
    },
  });
  return { id: owner.id, totpSecret, recoveryCodes };
}

export const totpNow = (secret: string, clock: Clock) => totpCodeAt(secret, clock.now());

export interface Client {
  cookie: string | undefined;
  csrf: string | undefined;
  call(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<LightMyRequestResponse>;
}

/** Client minimal qui conserve le cookie de session et le jeton CSRF, comme un navigateur. */
export function client(app: FastifyInstance): Client {
  const c: Client = {
    cookie: undefined,
    csrf: undefined,
    async call(method, url, body, headers = {}) {
      const res = await app.inject({
        method,
        url,
        payload: body as object | Buffer | undefined,
        headers: {
          origin: ORIGIN,
          ...(c.cookie ? { cookie: c.cookie } : {}),
          ...(c.csrf ? { 'x-csrf-token': c.csrf } : {}),
          ...headers,
        },
      });
      const set = res.cookies.find((k) => k.name.includes('relais_session'));
      if (set) c.cookie = set.value ? `${set.name}=${set.value}` : undefined;
      const json = res.headers['content-type']?.toString().includes('json')
        ? res.json()
        : undefined;
      if (json && typeof json === 'object' && 'csrfToken' in json) c.csrf = json.csrfToken;
      return res;
    },
  };
  return c;
}

/** Connexion complète mot de passe + TOTP. */
export async function loginFull(
  app: FastifyInstance,
  owner: SeededOwner,
  clock: FakeClock,
): Promise<Client> {
  // Chaque connexion utilise un nouveau pas TOTP (le rejeu d'un pas déjà consommé est refusé).
  clock.advance(30_000);
  const c = client(app);
  await c.call('POST', '/api/v1/auth/login', { email: EMAIL, password: PASSWORD });
  const res = await c.call('POST', '/api/v1/auth/totp', { code: totpNow(owner.totpSecret, clock) });
  if (res.statusCode !== 200) throw new Error(`login helper: ${res.statusCode} ${res.body}`);
  return c;
}

/** Client d'une personne de confiance : cookie de session dédié et jeton CSRF, comme un navigateur. */
export function referentClient(app: FastifyInstance): Client {
  const c: Client = {
    cookie: undefined,
    csrf: undefined,
    async call(method, url, body, headers = {}) {
      const res = await app.inject({
        method,
        url,
        payload: body as object | Buffer | undefined,
        headers: {
          origin: ORIGIN,
          ...(c.cookie ? { cookie: c.cookie } : {}),
          ...(c.csrf ? { 'x-csrf-token': c.csrf } : {}),
          ...headers,
        },
      });
      const set = res.cookies.find((k) => k.name.includes('relais_referent'));
      if (set) c.cookie = set.value ? `${set.name}=${set.value}` : undefined;
      const json = res.headers['content-type']?.toString().includes('json')
        ? res.json()
        : undefined;
      if (json && typeof json === 'object' && 'csrfToken' in json) c.csrf = json.csrfToken;
      return res;
    },
  };
  return c;
}
