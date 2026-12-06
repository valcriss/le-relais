/** Contrats du lot 6 : agents techniques, enrôlement, ressources déclarées localement, sources de fichiers. */

/** Version du protocole console ↔ agent : une version différente est refusée (pas de mise à jour distante). */
export const AGENT_PROTO = 1;
/** files : répertoire lisible ; archives : destination de sauvegarde ; command : commande préautorisée. */
export const RESOURCE_KINDS = ['files', 'archives', 'command'] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export type AgentStatus = 'pending' | 'online' | 'offline' | 'revoked';

/** Ressource déclarée par la politique locale de l'agent : jamais de chemin, seulement un identifiant stable. */
export interface AgentResourceView {
  id: string;
  kind: ResourceKind;
  label: string;
  available: boolean;
  freeBytes: number | null;
  /** Commande perturbante (arrêt, redémarrage d'un service). */
  disruptive: boolean;
}

export interface AgentView {
  id: string;
  name: string;
  status: AgentStatus;
  version: string | null;
  proto: number | null;
  compatible: boolean;
  enrolledAt: string | null;
  lastSeenAt: string | null;
  certExpiresAt: string | null;
  health: Record<string, string | number>;
  resources: AgentResourceView[];
}

export interface EnrollmentCreated {
  agent: AgentView;
  /** Affiché une seule fois : seul son hash est conservé. */
  token: string;
  expiresAt: string;
  consoleUrl: string;
  /** Empreinte SHA-256 de l'autorité interne : l'agent l'épingle (aucune confiance au premier contact). */
  caSha256: string;
}

export interface FileSourceView {
  id: string;
  folderId: string;
  name: string;
  agentId: string;
  agentName: string;
  resourceId: string;
  resourceLabel: string;
  subPath: string;
  agentStatus: AgentStatus;
  lastSeenAt: string | null;
}

export interface RemoteEntry {
  name: string;
  type: 'file' | 'dir';
  size: number;
  modifiedAt: string;
  mimeType: string;
  previewable: boolean;
  /** Une miniature peut être demandée (images décodables par l'agent). */
  thumbnail: boolean;
}

export interface RemoteListing {
  path: string;
  entries: RemoteEntry[];
  truncated: boolean;
}

const name = { type: 'string', minLength: 1, maxLength: 100 } as const;
const subPath = { type: 'string', maxLength: 1024 } as const;

export const enrollmentCreateSchema = {
  type: 'object',
  required: ['name'],
  additionalProperties: false,
  properties: { name },
} as const;

export const sourceCreateSchema = {
  type: 'object',
  required: ['name', 'agentId', 'resourceId'],
  additionalProperties: false,
  properties: {
    name,
    agentId: { type: 'string', minLength: 1, maxLength: 64 },
    resourceId: { type: 'string', minLength: 1, maxLength: 64 },
    subPath,
  },
} as const;

export const sourceUpdateSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: { name, subPath },
} as const;

// --- Protocole de l'agent (mTLS) ---
export const enrollBodySchema = {
  type: 'object',
  required: ['token', 'csr', 'version', 'proto'],
  additionalProperties: false,
  properties: {
    token: { type: 'string', minLength: 20, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' },
    csr: { type: 'string', minLength: 1, maxLength: 4096 },
    version: { type: 'string', minLength: 1, maxLength: 64 },
    proto: { type: 'integer' },
  },
} as const;

export const renewBodySchema = {
  type: 'object',
  required: ['csr'],
  additionalProperties: false,
  properties: { csr: { type: 'string', minLength: 1, maxLength: 4096 } },
} as const;

export const heartbeatBodySchema = {
  type: 'object',
  required: ['version', 'proto', 'resources'],
  additionalProperties: false,
  properties: {
    version: { type: 'string', minLength: 1, maxLength: 64 },
    proto: { type: 'integer' },
    health: {
      type: 'object',
      maxProperties: 20,
      additionalProperties: { anyOf: [{ type: 'string', maxLength: 100 }, { type: 'number' }] },
    },
    resources: {
      type: 'array',
      maxItems: 100,
      items: {
        type: 'object',
        required: ['id', 'kind', 'label', 'available'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,63}$' },
          kind: { type: 'string', enum: RESOURCE_KINDS },
          label: name,
          available: { type: 'boolean' },
          freeBytes: { type: ['integer', 'null'], minimum: 0 },
          disruptive: { type: 'boolean' },
        },
      },
    },
  },
} as const;
