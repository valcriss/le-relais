/** Contrats du lot 4 : continuité, notifications, simulations. */
export type ContinuityState =
  'STANDBY' | 'AWAITING_CONFIRMATION' | 'REMINDER_1' | 'REMINDER_2' | 'CONTINUITY_ACTIVE';

export interface ContinuityStatus {
  armed: boolean;
  state: ContinuityState;
  nDays: number;
  xDays: number;
  sendHour: number;
  timeZone: string;
  lastConfirmationAt: string;
  nextDueAt: string | null;
  maintenanceStartedAt: string | null;
  schedulerBlocked: boolean;
  mailEnabled: boolean;
  activation: { id: string; activatedAt: string } | null;
  pendingDeliveries: number;
  incidents: number;
  testEveryDays: number;
  spamCheckDue: boolean;
  version: number;
}

export interface ContinuitySettingsRequest {
  nDays: number;
  xDays: number;
  sendHour: number;
  timeZone: string;
  testEveryDays: number;
}

export const continuitySettingsSchema = {
  type: 'object',
  required: ['nDays', 'xDays', 'sendHour', 'timeZone', 'testEveryDays'],
  additionalProperties: false,
  properties: {
    nDays: { type: 'integer', minimum: 1, maximum: 365 },
    xDays: { type: 'integer', minimum: 1, maximum: 90 },
    sendHour: { type: 'integer', minimum: 0, maximum: 23 },
    timeZone: { type: 'string', minLength: 1, maxLength: 64 },
    testEveryDays: { type: 'integer', minimum: 1, maximum: 365 },
  },
} as const;

export interface TokenRequest {
  token: string;
}
export const tokenSchema = {
  type: 'object',
  required: ['token'],
  additionalProperties: false,
  properties: {
    token: { type: 'string', minLength: 20, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' },
  },
} as const;

export interface TemplateView {
  key: string;
  label: string;
  variables: string[];
  subject: string;
  text: string;
  html: string;
  customized: boolean;
  version: number;
}
export interface TemplateBody {
  subject: string;
  text: string;
  html: string;
}
export const templateBodySchema = {
  type: 'object',
  required: ['subject', 'text', 'html'],
  additionalProperties: false,
  properties: {
    subject: { type: 'string', maxLength: 300 },
    text: { type: 'string', maxLength: 30000 },
    html: { type: 'string', maxLength: 60000 },
  },
} as const;
export const templatePreviewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: templateBodySchema.properties,
} as const;

export interface TestAddressView {
  id: string;
  email: string;
  verified: boolean;
}
export const testAddressCreateSchema = {
  type: 'object',
  required: ['email'],
  additionalProperties: false,
  properties: { email: { type: 'string', format: 'email', maxLength: 254 } },
} as const;

export const notificationTestSchema = {
  type: 'object',
  required: ['template'],
  additionalProperties: false,
  properties: { template: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;

export type TestResult = 'inbox' | 'spam' | 'missing';
export const testResultSchema = {
  type: 'object',
  required: ['result'],
  additionalProperties: false,
  properties: { result: { type: 'string', enum: ['inbox', 'spam', 'missing'] } },
} as const;

export interface DeliveryView {
  id: string;
  template: string;
  recipient: string;
  status: string;
  attempts: number;
  error: string | null;
  createdAt: string;
  acceptedAt: string | null;
  isTest: boolean;
  testResult: string | null;
}

export interface Diagnostics {
  mailEnabled: boolean;
  smtp: { host: string; port: string; secure: boolean } | null;
  fromDomain: string | null;
  spf: { found: boolean; record: string | null } | null;
  dmarc: { found: boolean; record: string | null } | null;
  dkim: string;
  notice: string;
}

export interface SimulationView {
  id: string;
  status: string;
  state: ContinuityState;
  nDays: number;
  xDays: number;
  virtualNow: string;
  lastConfirmationAt: string;
  nextDueAt: string | null;
  allowlist: string[];
  createdAt: string;
  events: { virtualAt: string; type: string; detail: string }[];
  deliveries: {
    id: string;
    template: string;
    intended: string;
    used: string | null;
    status: string;
    error: string | null;
  }[];
}
export interface SimulationSummary {
  id: string;
  status: string;
  state: ContinuityState;
  virtualNow: string;
  createdAt: string;
}
export const simulationCreateSchema = {
  type: 'object',
  required: ['nDays', 'xDays'],
  additionalProperties: false,
  properties: {
    nDays: { type: 'integer', minimum: 1, maximum: 365 },
    xDays: { type: 'integer', minimum: 1, maximum: 90 },
  },
} as const;
export const simulationAdvanceSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    days: { type: 'integer', minimum: 1, maximum: 400 },
    toNextDeadline: { type: 'boolean' },
  },
} as const;
