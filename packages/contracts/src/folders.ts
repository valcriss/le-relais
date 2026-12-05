/** Dossiers, templates intégrés, ACL racine, contacts, procédures et documents (Lot 3). */

export const TEMPLATE_IDS = [
  'generic',
  'server',
  'application',
  'documents',
  'media',
  'domain',
  'account',
  'contract',
  'message',
  'backup',
] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export type FieldType = 'text' | 'url' | 'date' | 'markdown' | 'select' | 'money' | 'list';

export interface SelectOption {
  value: string;
  label: string;
}

export interface FieldSpec {
  key: string;
  label: string;
  type: FieldType;
  options?: readonly SelectOption[];
  /** Pour `list` : champs de chaque élément. */
  itemFields?: readonly FieldSpec[];
}

export interface TemplateSpec {
  id: TemplateId;
  label: string;
  description: string;
  /** Icône du jeu de symboles du design system. */
  icon: string;
  fields: readonly FieldSpec[];
}

const RESOURCE_KINDS: readonly SelectOption[] = [
  { value: 'container', label: 'Conteneur' },
  { value: 'database', label: 'Base de données' },
  { value: 'volume', label: 'Volume' },
  { value: 'files', label: 'Fichiers' },
  { value: 'compose', label: 'Projet Compose' },
  { value: 'git', label: 'Dépôt Git' },
  { value: 'other', label: 'Autre' },
];

const resources: FieldSpec = {
  key: 'resources',
  label: 'Ressources déclarées',
  type: 'list',
  itemFields: [
    { key: 'name', label: 'Nom', type: 'text' },
    { key: 'kind', label: 'Type', type: 'select', options: RESOURCE_KINDS },
  ],
};

/**
 * Templates intégrés au code (ADR 0007) : dix, versionnés avec l'application, aucun éditeur.
 * Les champs liés à l'agent, aux recettes et aux sources distantes arrivent avec les lots 6 et 7.
 */
export const TEMPLATES: readonly TemplateSpec[] = [
  {
    id: 'generic',
    label: 'Générique',
    description: 'Dossier libre : organisation et instructions générales.',
    icon: 'folder',
    fields: [{ key: 'organisation', label: 'Organisation', type: 'text' }],
  },
  {
    id: 'server',
    label: 'Serveur',
    description: 'Serveur ou hébergement : contrat, ressources déclarées, procédures.',
    icon: 'server',
    fields: [
      { key: 'hoster', label: 'Hébergeur', type: 'text' },
      { key: 'contractRef', label: 'Référence du contrat', type: 'text' },
      resources,
    ],
  },
  {
    id: 'application',
    label: 'Application',
    description: 'Application ou site : adresse, technologie, ressources à protéger.',
    icon: 'container',
    fields: [
      { key: 'url', label: 'Adresse (URL)', type: 'url' },
      { key: 'technology', label: 'Technologie', type: 'text' },
      resources,
    ],
  },
  {
    id: 'documents',
    label: 'Documents',
    description: 'Documents internes consultables et téléchargeables.',
    icon: 'file-text',
    fields: [],
  },
  {
    id: 'media',
    label: 'Photos et vidéos',
    description: 'Photos et vidéos conservées avec leurs originaux.',
    icon: 'images',
    fields: [],
  },
  {
    id: 'domain',
    label: 'Nom de domaine',
    description:
      'Registrar, expiration, DNS et procédure de transfert (aucune mutation automatique).',
    icon: 'globe',
    fields: [
      { key: 'registrar', label: 'Registrar', type: 'text' },
      { key: 'owner', label: 'Titulaire', type: 'text' },
      { key: 'expiresAt', label: 'Date d’expiration', type: 'date' },
      {
        key: 'renewal',
        label: 'Renouvellement',
        type: 'select',
        options: [
          { value: 'auto', label: 'Automatique' },
          { value: 'manual', label: 'Manuel' },
        ],
      },
      { key: 'dns', label: 'Enregistrements DNS', type: 'markdown' },
      { key: 'transferProcedure', label: 'Procédure de transfert', type: 'markdown' },
    ],
  },
  {
    id: 'account',
    label: 'Compte numérique',
    description: 'Compte chez un fournisseur : référence Bitwarden, fermeture ou transfert manuel.',
    icon: 'key-round',
    fields: [
      { key: 'provider', label: 'Fournisseur', type: 'text' },
      {
        key: 'closure',
        label: 'Sort du compte',
        type: 'select',
        options: [
          { value: 'close', label: 'Fermeture manuelle' },
          { value: 'transfer', label: 'Transfert manuel' },
          { value: 'keep', label: 'À conserver' },
        ],
      },
      { key: 'closureProcedure', label: 'Procédure', type: 'markdown' },
    ],
  },
  {
    id: 'contract',
    label: 'Contrat et abonnement',
    description: 'Fournisseur, montant, périodicité, échéance et résiliation.',
    icon: 'receipt',
    fields: [
      { key: 'provider', label: 'Fournisseur', type: 'text' },
      { key: 'amountCents', label: 'Montant (centimes)', type: 'money' },
      {
        key: 'currency',
        label: 'Devise',
        type: 'select',
        options: [
          { value: 'EUR', label: 'Euro' },
          { value: 'CHF', label: 'Franc suisse' },
          { value: 'GBP', label: 'Livre sterling' },
          { value: 'USD', label: 'Dollar américain' },
        ],
      },
      {
        key: 'periodicity',
        label: 'Périodicité',
        type: 'select',
        options: [
          { value: 'monthly', label: 'Mensuelle' },
          { value: 'quarterly', label: 'Trimestrielle' },
          { value: 'yearly', label: 'Annuelle' },
          { value: 'once', label: 'Unique' },
        ],
      },
      { key: 'dueDate', label: 'Prochaine échéance', type: 'date' },
      { key: 'cancellationProcedure', label: 'Procédure de résiliation', type: 'markdown' },
    ],
  },
  {
    id: 'message',
    label: 'Message personnel',
    description: 'Texte destiné à des personnes de confiance, partagé par les droits de la racine.',
    icon: 'mail',
    fields: [{ key: 'body', label: 'Message', type: 'markdown' }],
  },
  {
    id: 'backup',
    label: 'Sauvegarde',
    description: 'Sources sauvegardées, emplacement et procédure de récupération.',
    icon: 'archive',
    fields: [
      { key: 'sources', label: 'Sources', type: 'markdown' },
      { key: 'location', label: 'Emplacement', type: 'text' },
      { key: 'recoveryProcedure', label: 'Procédure de récupération', type: 'markdown' },
    ],
  },
];

export const templateById = (id: string): TemplateSpec | undefined =>
  TEMPLATES.find((t) => t.id === id);

const MAX_TEXT = 200;
const MAX_URL = 500;
const MAX_MARKDOWN = 20_000;
const MAX_LIST = 100;
const MAX_MONEY = 1_000_000_000_000;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isCalendarDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
}

function isHttpUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function emptyValue(v: unknown): boolean {
  return v === undefined || v === null || v === '';
}

function checkField(f: FieldSpec, v: unknown, path: string, errors: string[]): unknown {
  const bad = (why: string): undefined => {
    errors.push(`${path} : ${why}`);
    return undefined;
  };
  switch (f.type) {
    case 'text':
      if (typeof v !== 'string') return bad('texte attendu');
      return v.trim().length > MAX_TEXT ? bad('trop long') : v.trim();
    case 'markdown':
      if (typeof v !== 'string') return bad('texte attendu');
      return v.length > MAX_MARKDOWN ? bad('trop long') : v;
    case 'url':
      if (typeof v !== 'string' || v.length > MAX_URL || !isHttpUrl(v)) {
        return bad('adresse http(s) valide attendue');
      }
      return v;
    case 'date':
      return typeof v === 'string' && isCalendarDate(v) ? v : bad('date AAAA-MM-JJ attendue');
    case 'select':
      return f.options?.some((o) => o.value === v) ? v : bad('valeur non autorisée');
    case 'money':
      return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_MONEY
        ? v
        : bad('montant entier positif attendu');
    case 'list': {
      if (!Array.isArray(v) || v.length > MAX_LIST) return bad('liste invalide');
      const items = v.map((item, i) => {
        if (!isPlainObject(item)) return bad(`élément ${i + 1} invalide`);
        return checkObject(f.itemFields ?? [], item, `${path}[${i + 1}]`, errors);
      });
      return items.every((i) => i !== undefined) ? items : undefined;
    }
  }
}

function checkObject(
  fields: readonly FieldSpec[],
  raw: Record<string, unknown>,
  path: string,
  errors: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (!fields.some((f) => f.key === key)) errors.push(`${path}.${key} : champ inconnu`);
  }
  for (const f of fields) {
    const v = raw[f.key];
    if (emptyValue(v)) continue;
    const checked = checkField(f, v, `${path}.${f.key}`, errors);
    if (checked !== undefined) out[f.key] = checked;
  }
  return out;
}

export type ConfigValidation =
  { ok: true; value: Record<string, unknown> } | { ok: false; errors: string[] };

/** Valide et normalise la configuration spécifique d'un template ; les champs inconnus sont refusés. */
export function validateFolderConfig(template: TemplateId, raw: unknown): ConfigValidation {
  const spec = templateById(template);
  if (!spec) return { ok: false, errors: ['template inconnu'] };
  if (!isPlainObject(raw)) return { ok: false, errors: ['configuration : objet attendu'] };
  const errors: string[] = [];
  const value = checkObject(spec.fields, raw, 'config', errors);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value };
}

// --- Dossiers ---

export const FOLDER_PRIORITIES = ['low', 'normal', 'high', 'critical'] as const;
export type FolderPriority = (typeof FOLDER_PRIORITIES)[number];

export interface FolderSummary {
  id: string;
  parentId: string | null;
  template: TemplateId;
  name: string;
  icon: string;
  position: number;
  priority: FolderPriority;
}

export interface FolderDetail extends FolderSummary {
  description: string;
  instructions: string;
  lastVerifiedAt: string | null;
  config: Record<string, unknown>;
  bitwardenRefs: string[];
  version: number;
  createdAt: string;
  updatedAt: string;
  /** Racine résolue côté serveur. */
  rootId: string;
  /** Chemin de la racine au dossier (inclus). */
  path: { id: string; name: string }[];
  childCount: number;
}

const id = { type: 'string', minLength: 1, maxLength: 64 } as const;
const shortText = { type: 'string', minLength: 1, maxLength: 200 } as const;
const optText = { type: 'string', maxLength: 2000 } as const;

export interface FolderCreateRequest {
  parentId?: string | null;
  template: TemplateId;
  name: string;
  description?: string;
  icon?: string;
  instructions?: string;
  priority?: FolderPriority;
  config?: Record<string, unknown>;
  bitwardenRefs?: string[];
}

const folderFields = {
  name: shortText,
  description: optText,
  icon: { type: 'string', minLength: 1, maxLength: 40, pattern: '^[a-z0-9-]+$' },
  instructions: { type: 'string', maxLength: MAX_MARKDOWN },
  priority: { type: 'string', enum: FOLDER_PRIORITIES },
  config: { type: 'object' },
  bitwardenRefs: { type: 'array', maxItems: 50, items: shortText },
} as const;

export const folderCreateSchema = {
  type: 'object',
  required: ['template', 'name'],
  additionalProperties: false,
  properties: {
    parentId: { anyOf: [id, { type: 'null' }] },
    template: { type: 'string', enum: TEMPLATE_IDS },
    ...folderFields,
  },
} as const;

/** Le template est immuable : il n'apparaît pas ici et tout champ inconnu est refusé. */
export interface FolderUpdateRequest {
  version: number;
  name?: string;
  description?: string;
  icon?: string;
  instructions?: string;
  priority?: FolderPriority;
  lastVerifiedAt?: string | null;
  config?: Record<string, unknown>;
  bitwardenRefs?: string[];
}

export const folderUpdateSchema = {
  type: 'object',
  required: ['version'],
  additionalProperties: false,
  properties: {
    version: { type: 'integer', minimum: 1 },
    lastVerifiedAt: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] },
    ...folderFields,
  },
} as const;

export interface FolderMoveRequest {
  parentId: string | null;
  /** Position parmi les frères dans le nouveau parent ; par défaut en dernier. */
  index?: number;
  /** Confirmation des pertes de droits (ACL supprimées, accès perdus). */
  confirmLosses?: boolean;
}

export const folderMoveSchema = {
  type: 'object',
  required: ['parentId'],
  additionalProperties: false,
  properties: {
    parentId: { anyOf: [id, { type: 'null' }] },
    index: { type: 'integer', minimum: 0, maximum: 100000 },
    confirmLosses: { type: 'boolean' },
  },
} as const;

export interface AccessChange {
  trustedUserId: string;
  displayName: string;
  before: boolean;
  after: boolean;
}

export interface MovePreview {
  /** Personnes dont l'accès change (gain ou perte) ; les autres sont inchangées. */
  changes: AccessChange[];
  /** ACL propres supprimées par le déplacement (racine déplacée sous une autre racine). */
  removedGrants: { trustedUserId: string; displayName: string }[];
  /** Dossiers déplacés avec leurs descendants (nombre total). */
  movedFolders: number;
  documents: number;
  /** Vrai si une confirmation explicite est requise (pertes de droits). */
  requiresConfirmation: boolean;
}

// --- Personnes de confiance (profil minimal ; liens et OTP au lot 5) et ACL racine ---

export interface TrustedUserSummary {
  id: string;
  displayName: string;
  label: string | null;
}

export interface TrustedUserCreateRequest {
  displayName: string;
  label?: string;
}

export const trustedUserCreateSchema = {
  type: 'object',
  required: ['displayName'],
  additionalProperties: false,
  properties: {
    displayName: shortText,
    label: { type: 'string', maxLength: 100 },
  },
} as const;

export interface RootGrantsResponse {
  rootId: string;
  trustedUserIds: string[];
}

export interface RootGrantsRequest {
  trustedUserIds: string[];
}

export const rootGrantsSchema = {
  type: 'object',
  required: ['trustedUserIds'],
  additionalProperties: false,
  properties: { trustedUserIds: { type: 'array', maxItems: 200, items: id } },
} as const;

// --- Contacts ---

export interface ContactInput {
  name: string;
  company?: string;
  role?: string;
  emails?: string[];
  phone?: string;
  address?: string;
  notes?: string;
}

export interface ContactSummary extends Required<ContactInput> {
  id: string;
}

export const contactSchema = {
  type: 'object',
  required: ['name'],
  additionalProperties: false,
  properties: {
    name: shortText,
    company: { type: 'string', maxLength: 200 },
    role: { type: 'string', maxLength: 200 },
    emails: {
      type: 'array',
      maxItems: 10,
      items: { type: 'string', format: 'email', maxLength: 254 },
    },
    phone: { type: 'string', maxLength: 50 },
    address: { type: 'string', maxLength: 500 },
    notes: { type: 'string', maxLength: 5000 },
  },
} as const;

export interface FolderContactLink {
  contact: ContactSummary;
  role: string;
  priority: number;
  circumstances: string;
}

export interface FolderContactRequest {
  role?: string;
  priority?: number;
  circumstances?: string;
}

export const folderContactSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    role: { type: 'string', maxLength: 200 },
    priority: { type: 'integer', minimum: 0, maximum: 1000 },
    circumstances: { type: 'string', maxLength: 1000 },
  },
} as const;

// --- Procédures ---

export const PROCEDURE_KINDS = [
  'install',
  'restore',
  'admin',
  'maintenance',
  'troubleshoot',
  'migration',
  'shutdown',
] as const;
export type ProcedureKind = (typeof PROCEDURE_KINDS)[number];

export interface ProcedureInput {
  kind: ProcedureKind;
  title: string;
  body: string;
  lastVerifiedAt?: string | null;
}

export interface ProcedureSummary extends Omit<ProcedureInput, 'lastVerifiedAt'> {
  id: string;
  folderId: string;
  lastVerifiedAt: string | null;
  updatedAt: string;
}

export const procedureCreateSchema = {
  type: 'object',
  required: ['kind', 'title', 'body'],
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: PROCEDURE_KINDS },
    title: shortText,
    body: { type: 'string', maxLength: MAX_MARKDOWN },
    lastVerifiedAt: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] },
  },
} as const;

export const procedureUpdateSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    kind: { type: 'string', enum: PROCEDURE_KINDS },
    title: shortText,
    body: { type: 'string', maxLength: MAX_MARKDOWN },
    lastVerifiedAt: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] },
  },
} as const;

// --- Documents internes (chiffrés au repos) ---

export interface DocumentSummary {
  id: string;
  folderId: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  createdAt: string;
  /** Aperçu intégré possible (types sûrs) ; sinon téléchargement en pièce jointe. */
  previewable: boolean;
}

export const documentRenameSchema = {
  type: 'object',
  required: ['name'],
  additionalProperties: false,
  properties: { name: shortText },
} as const;

/** Types dont l'aperçu intégré est autorisé ; tout le reste est servi en pièce jointe. */
export const PREVIEWABLE_MIME_TYPES: readonly string[] = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'text/plain',
  'text/markdown',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'video/mp4',
  'video/webm',
];
