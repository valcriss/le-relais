/** Contrats du lot 8 : supervision, maintenance, mode sécurisé et sauvegardes de la console. */

export type HealthLevel = 'ok' | 'warning' | 'critical' | 'unknown';

export interface HealthCheck {
  id: string;
  label: string;
  level: HealthLevel;
  /** Texte sobre, sans secret ni identifiant interne. */
  detail: string;
}

export type BackupKind = 'manual' | 'auto' | 'pre-migration' | 'pre-restore';

export interface BackupView {
  name: string;
  createdAt: string;
  kind: BackupKind;
  bytes: number;
  sha256: string;
  appVersion: string;
  /** Dernière migration appliquée au moment de la sauvegarde. */
  schema: string;
  /** Protégée : jamais supprimée par la rétention. */
  protected: boolean;
  verifiedAt: string | null;
  verifyOk: boolean | null;
}

export interface BackupSettings {
  autoBackup: boolean;
  autoEveryHours: number;
  keepDaily: number;
  keepWeekly: number;
  keepMonthly: number;
}

export interface SystemStatus {
  version: string;
  now: string;
  maintenanceAt: string | null;
  safeModeAt: string | null;
  checks: HealthCheck[];
  backups: {
    settings: BackupSettings;
    keyConfigured: boolean;
    count: number;
    lastAt: string | null;
    /** Aucune copie indépendante n'est gérée par la console (destinations distantes : lot ultérieur). */
    independentCopy: false;
  };
}

export interface BackupKeyView {
  /** Clé de déchiffrement (base64, 32 octets) : à conserver HORS de la console. */
  key: string;
}

export const backupCreateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {},
} as const;

export const backupProtectSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['protected'],
  properties: { protected: { type: 'boolean' } },
} as const;

export const backupSettingsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['autoBackup', 'autoEveryHours', 'keepDaily', 'keepWeekly', 'keepMonthly'],
  properties: {
    autoBackup: { type: 'boolean' },
    autoEveryHours: { type: 'integer', minimum: 1, maximum: 720 },
    keepDaily: { type: 'integer', minimum: 0, maximum: 365 },
    keepWeekly: { type: 'integer', minimum: 0, maximum: 104 },
    keepMonthly: { type: 'integer', minimum: 0, maximum: 120 },
  },
} as const;

export const backupNameParam = {
  type: 'object',
  required: ['name'],
  properties: {
    name: { type: 'string', pattern: '^relais-[0-9]{8}T[0-9]{6}Z-[a-z-]{4,13}-[0-9a-f]{6}\\.rlb$' },
  },
} as const;
