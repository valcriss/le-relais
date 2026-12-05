import type { FolderPriority } from './folders.js';

/** Contrats du lot 5 : personnes de confiance (adresses, liens), espace référent, tâches, exports. */

// --- Administration des personnes de confiance ---
export interface TrustedEmailView {
  id: string;
  email: string;
  verified: boolean;
  /** Le lien lui-même n'est jamais exposé : seul son état l'est. */
  link: 'none' | 'active' | 'revoked';
  lastUsedAt: string | null;
}

export interface TrustedUserDetail {
  id: string;
  displayName: string;
  firstName: string;
  label: string | null;
  phone: string | null;
  welcomeMessage: string | null;
  shareContact: boolean;
  emails: TrustedEmailView[];
  activeSessions: number;
}

export interface TrustedProfileRequest {
  displayName?: string;
  firstName?: string;
  label?: string | null;
  phone?: string | null;
  welcomeMessage?: string | null;
  shareContact?: boolean;
}

export const trustedProfileSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    displayName: { type: 'string', minLength: 1, maxLength: 200 },
    firstName: { type: 'string', minLength: 1, maxLength: 100 },
    label: { type: ['string', 'null'], maxLength: 100 },
    phone: { type: ['string', 'null'], maxLength: 50 },
    welcomeMessage: { type: ['string', 'null'], maxLength: 2000 },
    shareContact: { type: 'boolean' },
  },
} as const;

export const trustedEmailSchema = {
  type: 'object',
  required: ['email'],
  additionalProperties: false,
  properties: { email: { type: 'string', format: 'email', maxLength: 254 } },
} as const;

export const codeBodySchema = {
  type: 'object',
  required: ['code'],
  additionalProperties: false,
  properties: { code: { type: 'string', pattern: '^[0-9]{6}$' } },
} as const;

// --- Espace référent ---
export interface ReferentSessionInfo {
  displayName: string;
  firstName: string;
  welcomeMessage: string | null;
  email: string;
  ownerFirstName: string;
  activatedAt: string;
  expiresAt: string;
  csrfToken: string;
}

export const OTP_ACTIONS = ['export'] as const;
export type OtpAction = (typeof OTP_ACTIONS)[number];

export const otpRequestSchema = {
  type: 'object',
  required: ['action'],
  additionalProperties: false,
  properties: { action: { type: 'string', enum: OTP_ACTIONS } },
} as const;

export const TASK_STATUSES = [
  'TODO',
  'IN_PROGRESS',
  'WAITING',
  'BLOCKED',
  'DONE',
  'DROPPED',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface TaskView {
  id: string;
  folderId: string;
  folderName: string;
  title: string;
  description: string;
  priority: FolderPriority;
  status: TaskStatus;
  dueAt: string | null;
  complementary: boolean;
  assignedToMe: boolean;
  /** Nom du responsable, uniquement s'il a choisi de partager ses coordonnées (ou si c'est moi). */
  assigneeName: string | null;
  /** Prérequis non terminés : accessibles (titre) ; les autres ne sont que comptés, sans nom ni contenu. */
  blockedBy: { id: string; title: string }[];
  hiddenBlockers: number;
}

export interface TaskEventView {
  at: string;
  actor: string;
  type: string;
  fromStatus: TaskStatus | null;
  toStatus: TaskStatus | null;
  comment: string | null;
}

export interface TaskDetail extends TaskView {
  events: TaskEventView[];
}

export interface DashboardView {
  ownerFirstName: string;
  activatedAt: string;
  folders: number;
  tasks: Record<TaskStatus, number>;
  mine: number;
  progress: number;
  priority: TaskView[];
}

export interface DirectoryEntry {
  id: string;
  displayName: string;
  label: string | null;
  phone: string | null;
  emails: string[];
  self: boolean;
}

export interface SearchResults {
  folders: { id: string; name: string }[];
  procedures: { id: string; folderId: string; title: string }[];
  documents: { id: string; folderId: string; name: string }[];
  contacts: { id: string; folderId: string; name: string }[];
  tasks: { id: string; folderId: string; title: string }[];
}

export const tokenBodySchema = {
  type: 'object',
  required: ['token'],
  additionalProperties: false,
  properties: {
    token: { type: 'string', minLength: 20, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' },
  },
} as const;

export const taskStatusSchema = {
  type: 'object',
  required: ['status'],
  additionalProperties: false,
  properties: { status: { type: 'string', enum: TASK_STATUSES } },
} as const;

export const taskCommentSchema = {
  type: 'object',
  required: ['comment'],
  additionalProperties: false,
  properties: { comment: { type: 'string', minLength: 1, maxLength: 5000 } },
} as const;

/** Tâche complémentaire créée par une personne de confiance (jamais de fichier). */
export interface ComplementaryTaskInput {
  title: string;
  description?: string;
  priority?: FolderPriority;
}
export const complementaryTaskSchema = {
  type: 'object',
  required: ['title'],
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 200 },
    description: { type: 'string', maxLength: 20000 },
    priority: { type: 'string', enum: ['low', 'normal', 'high', 'critical'] },
  },
} as const;

// --- Tâches préparées (administration) ---
export interface TaskDefinitionView {
  id: string;
  folderId: string;
  title: string;
  description: string;
  position: number;
  priority: FolderPriority;
  dueAfterDays: number | null;
  assigneeId: string | null;
  prerequisiteIds: string[];
  version: number;
}

export interface TaskDefinitionInput {
  title: string;
  description?: string;
  priority?: FolderPriority;
  dueAfterDays?: number | null;
  assigneeId?: string | null;
  prerequisiteIds?: string[];
}

const definitionProps = {
  title: { type: 'string', minLength: 1, maxLength: 200 },
  description: { type: 'string', maxLength: 20000 },
  priority: { type: 'string', enum: ['low', 'normal', 'high', 'critical'] },
  dueAfterDays: { type: ['integer', 'null'], minimum: 0, maximum: 3650 },
  assigneeId: { type: ['string', 'null'], maxLength: 64 },
  prerequisiteIds: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 64 } },
} as const;
export const taskDefinitionCreateSchema = {
  type: 'object',
  required: ['title'],
  additionalProperties: false,
  properties: definitionProps,
} as const;
export const taskDefinitionUpdateSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: definitionProps,
} as const;
