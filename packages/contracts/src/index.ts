/** Contrats partagés entre frontend, backend et agent. Source de vérité des schémas d'API. */

export type HealthStatus = 'ok';

export interface HealthResponse {
  status: HealthStatus;
  service: string;
  version: string;
}

/** Schéma JSON de la réponse de santé (utilisé par Fastify pour valider la sérialisation). */
export const healthResponseSchema = {
  type: 'object',
  required: ['status', 'service', 'version'],
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['ok'] },
    service: { type: 'string' },
    version: { type: 'string' },
  },
} as const;

/** Erreur API standardisée : aucun détail sensible, toujours un identifiant de corrélation. */
export interface ApiError {
  code: string;
  message: string;
  correlationId: string;
}

export const errorResponseSchema = {
  type: 'object',
  required: ['code', 'message', 'correlationId'],
  additionalProperties: false,
  properties: {
    code: { type: 'string' },
    message: { type: 'string' },
    correlationId: { type: 'string' },
  },
} as const;

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export interface SetupStartRequest {
  setupToken: string;
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  passwordConfirmation: string;
}

export const setupStartSchema = {
  type: 'object',
  required: ['setupToken', 'firstName', 'lastName', 'email', 'password', 'passwordConfirmation'],
  additionalProperties: false,
  properties: {
    setupToken: { type: 'string', minLength: 1, maxLength: 256 },
    firstName: { type: 'string', minLength: 1, maxLength: 100 },
    lastName: { type: 'string', minLength: 1, maxLength: 100 },
    email: { type: 'string', format: 'email', maxLength: 254 },
    password: { type: 'string', minLength: 1, maxLength: 1024 },
    passwordConfirmation: { type: 'string', minLength: 1, maxLength: 1024 },
  },
} as const;

export interface SetupStartResponse {
  csrfToken: string;
  totpUri: string;
  totpQrSvg: string;
}

export interface CodeRequest {
  code: string;
}

export const codeSchema = {
  type: 'object',
  required: ['code'],
  additionalProperties: false,
  properties: { code: { type: 'string', minLength: 6, maxLength: 32 } },
} as const;

export interface LoginRequest {
  email: string;
  password: string;
}

export const loginSchema = {
  type: 'object',
  required: ['email', 'password'],
  additionalProperties: false,
  properties: {
    email: { type: 'string', maxLength: 254 },
    password: { type: 'string', maxLength: 1024 },
  },
} as const;

export type SessionStage = 'setup' | 'mfa_pending' | 'full';

export interface SessionInfo {
  authenticated: boolean;
  stage?: SessionStage;
  csrfToken?: string;
}

export interface SessionSummary {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  userAgent: string | null;
  ip: string | null;
  current: boolean;
}

export type MfaMethod = 'totp' | 'passkey' | 'recovery';

export interface LoginResponse {
  mfaRequired: true;
  methods: MfaMethod[];
  csrfToken: string;
}

/** Options WebAuthn au format JSON (PublicKeyCredential*OptionsJSON), produites par le serveur. */
export interface PasskeyOptionsResponse {
  options: Record<string, unknown>;
}

/** Réponse WebAuthn au format JSON (toJSON() du navigateur), validée en profondeur côté serveur. */
export interface PasskeyVerifyRequest {
  response: Record<string, unknown>;
  name?: string;
}

export const passkeyVerifySchema = {
  type: 'object',
  required: ['response'],
  additionalProperties: false,
  properties: {
    // Structure interne validée par la bibliothèque WebAuthn ; la taille est bornée par le serveur.
    response: {
      type: 'object',
      required: ['id', 'rawId', 'type', 'response'],
      properties: {
        id: { type: 'string', maxLength: 1400 },
        rawId: { type: 'string', maxLength: 1400 },
        type: { type: 'string', enum: ['public-key'] },
        response: { type: 'object' },
      },
    },
    name: { type: 'string', minLength: 1, maxLength: 60 },
  },
} as const;

export interface PasskeySummary {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  deviceType: string;
  backedUp: boolean;
}

export interface RecoveryCodesResponse {
  codes: string[];
}

export interface RecoveryCodesStatus {
  remaining: number;
  total: number;
}

export interface SetupStatus {
  closed: boolean;
}

export interface SetupProgress {
  totpConfirmed: boolean;
  passkeys: number;
  recoveryCodesGenerated: boolean;
}

export interface LoginEventSummary {
  id: string;
  at: string;
  result: 'success' | 'failure';
  method: string;
  ip: string | null;
  userAgent: string | null;
}

export interface LockdownStatus {
  active: boolean;
  since: string | null;
}

export * from './folders.js';
export * from './continuity.js';
export * from './referents.js';
export * from './agents.js';
export * from './recipes.js';
export * from './system.js';
