/** Contrats du lot 7 : recettes de sauvegarde, exécutions (jobs), archives, destinations et partages. */

const name = { type: 'string', minLength: 1, maxLength: 120 } as const;
const id = { type: 'string', minLength: 1, maxLength: 64 } as const;
const resourceId = { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,63}$' } as const;

/** Étape « fichiers » : un répertoire d'une ressource déclarée par l'agent, archivé en tar.gz. */
export interface FilesStep {
  kind: 'files';
  resourceId: string;
  /** Chemin RELATIF sous la ressource ('' = toute la ressource). */
  path: string;
  /** Motifs d'exclusion (noms ou chemins relatifs, jokers * ? [..]). */
  exclude: string[];
}

/**
 * Étape « commande » : une commande locale PRÉAUTORISÉE désignée par son identifiant (jamais d'argument libre).
 * Une commande perturbante (arrêt d'un service) exige une commande de rétablissement, toujours exécutée à la
 * finalisation, même en cas d'échec ou d'annulation.
 */
export interface CommandStep {
  kind: 'command';
  commandId: string;
  undoCommandId?: string;
}

export type RecipeStep = FilesStep | CommandStep;

export interface RecipeDefinition {
  steps: RecipeStep[];
  /** Chiffrement AES-256-GCM de l'archive (clé propre à l'archive, scellée par la console). */
  encrypt: boolean;
  /** Destinations (sur l'agent de la recette) où l'archive est déposée puis vérifiée. */
  destinationIds: string[];
  /** Rétention : nombre d'archives NON protégées conservées par destination. */
  keepLast: number;
  /** Planification non perturbante : toutes les N heures (null = manuelle). */
  everyHours: number | null;
  /** Autorise le partage de l'archive par lien temporaire. */
  allowSharing: boolean;
}

export const recipeDefinitionSchema = {
  type: 'object',
  required: ['steps', 'encrypt', 'destinationIds', 'keepLast', 'everyHours', 'allowSharing'],
  additionalProperties: false,
  properties: {
    steps: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      items: {
        oneOf: [
          {
            type: 'object',
            required: ['kind', 'resourceId', 'path', 'exclude'],
            additionalProperties: false,
            properties: {
              kind: { type: 'string', enum: ['files'] },
              resourceId,
              path: { type: 'string', maxLength: 1024 },
              exclude: {
                type: 'array',
                maxItems: 50,
                items: { type: 'string', minLength: 1, maxLength: 200 },
              },
            },
          },
          {
            type: 'object',
            required: ['kind', 'commandId'],
            additionalProperties: false,
            properties: {
              kind: { type: 'string', enum: ['command'] },
              commandId: resourceId,
              undoCommandId: resourceId,
            },
          },
        ],
      },
    },
    encrypt: { type: 'boolean' },
    destinationIds: { type: 'array', minItems: 1, maxItems: 5, items: id },
    keepLast: { type: 'integer', minimum: 1, maximum: 365 },
    everyHours: { type: ['integer', 'null'], minimum: 1, maximum: 8760 },
    allowSharing: { type: 'boolean' },
  },
} as const;

export interface RecipeInput {
  name: string;
  agentId: string;
  definition: RecipeDefinition;
}

export const recipeCreateSchema = {
  type: 'object',
  required: ['name', 'agentId', 'definition'],
  additionalProperties: false,
  properties: { name, agentId: id, definition: recipeDefinitionSchema },
} as const;

export const recipeUpdateSchema = {
  type: 'object',
  required: ['name', 'definition'],
  additionalProperties: false,
  properties: { name, definition: recipeDefinitionSchema },
} as const;

export interface RecipeView {
  id: string;
  folderId: string;
  name: string;
  agentId: string;
  agentName: string;
  version: number;
  definition: RecipeDefinition;
  /** Contient une étape perturbante : lancement manuel uniquement, jamais planifié. */
  disruptive: boolean;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  updatedAt: string;
}

export type JobStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED' | 'UNKNOWN';
export type StepStatus = 'PENDING' | 'RUNNING' | 'OK' | 'FAILED' | 'SKIPPED';

export interface JobStepView {
  position: number;
  kind: string;
  label: string;
  status: StepStatus;
  startedAt: string | null;
  finishedAt: string | null;
  /** Détails non sensibles (octets, fichiers, durée, code d'erreur). */
  detail: Record<string, unknown>;
}

export interface JobView {
  id: string;
  recipeId: string;
  recipeName: string;
  recipeVersion: number;
  status: JobStatus;
  trigger: 'manual' | 'schedule';
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  cancelRequested: boolean;
  steps: JobStepView[];
  archiveId: string | null;
}

export type CopyStatus = 'OK' | 'MISSING' | 'CORRUPT' | 'UNREACHABLE' | 'DELETED';

export interface ArchiveCopyView {
  id: string;
  destinationId: string;
  destinationName: string;
  status: CopyStatus;
  verifiedAt: string | null;
}

export interface ArchiveView {
  id: string;
  recipeId: string;
  recipeName: string;
  folderId: string;
  jobId: string;
  name: string;
  bytes: number;
  sha256: string;
  encrypted: boolean;
  protected: boolean;
  sharingAllowed: boolean;
  createdAt: string;
  copies: ArchiveCopyView[];
}

export interface DestinationView {
  id: string;
  name: string;
  agentId: string;
  agentName: string;
  resourceId: string;
  resourceLabel: string;
  available: boolean;
}

export const destinationCreateSchema = {
  type: 'object',
  required: ['name', 'agentId', 'resourceId'],
  additionalProperties: false,
  properties: { name, agentId: id, resourceId },
} as const;

export interface ShareView {
  id: string;
  archiveId: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  downloads: number;
  maxDownloads: number;
}

export const shareCreateSchema = {
  type: 'object',
  required: ['ttlHours', 'maxDownloads'],
  additionalProperties: false,
  properties: {
    ttlHours: { type: 'integer', minimum: 1, maximum: 72 },
    maxDownloads: { type: 'integer', minimum: 1, maximum: 10 },
  },
} as const;

export interface ShareCreated extends ShareView {
  /** Lien d'accès : affiché une seule fois (seule son empreinte est conservée). */
  url: string;
}

export interface SharePublicInfo {
  name: string;
  bytes: number;
  sha256: string;
  encrypted: boolean;
  expiresAt: string;
}

export const archiveProtectSchema = {
  type: 'object',
  required: ['protected'],
  additionalProperties: false,
  properties: { protected: { type: 'boolean' } },
} as const;

export interface ArchiveKey {
  /** Clé AES-256 en base64, pour « relais-agent decrypt --key-file ». Affichée sur demande (ré-authentification). */
  key: string;
}
