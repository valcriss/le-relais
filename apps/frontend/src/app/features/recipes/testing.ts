import type {
  AgentView,
  ArchiveView,
  DestinationView,
  JobView,
  RecipeView,
} from '@relais/contracts';

/** Données synthétiques pour les tests des composants de recettes (aucun appel réseau). */
export const AGENT: AgentView = {
  id: 'a1',
  name: 'Serveur A',
  status: 'online',
  version: '1.0.0',
  proto: 1,
  compatible: true,
  enrolledAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: '2026-12-05T08:00:00.000Z',
  certExpiresAt: '2027-03-01T00:00:00.000Z',
  health: {},
  resources: [
    {
      id: 'docs',
      kind: 'files',
      label: 'Documents',
      available: true,
      freeBytes: null,
      disruptive: false,
    },
    {
      id: 'coffre',
      kind: 'archives',
      label: 'Coffre',
      available: true,
      freeBytes: 10,
      disruptive: false,
    },
    {
      id: 'dump',
      kind: 'command',
      label: 'Export base',
      available: true,
      freeBytes: null,
      disruptive: false,
    },
    {
      id: 'stop',
      kind: 'command',
      label: 'Arrêter',
      available: true,
      freeBytes: null,
      disruptive: true,
    },
    {
      id: 'start',
      kind: 'command',
      label: 'Démarrer',
      available: true,
      freeBytes: null,
      disruptive: false,
    },
  ],
};

export const DESTINATION: DestinationView = {
  id: 'd1',
  name: 'Coffre local',
  agentId: 'a1',
  agentName: 'Serveur A',
  resourceId: 'coffre',
  resourceLabel: 'Coffre',
  available: true,
};

export const RECIPE: RecipeView = {
  id: 'r1',
  folderId: 'f1',
  name: 'Nocturne',
  agentId: 'a1',
  agentName: 'Serveur A',
  version: 2,
  definition: {
    steps: [
      { kind: 'files', resourceId: 'docs', path: 'photos', exclude: ['*.tmp'] },
      { kind: 'command', commandId: 'stop', undoCommandId: 'start' },
    ],
    encrypt: true,
    destinationIds: ['d1'],
    keepLast: 5,
    everyHours: 24,
    allowSharing: true,
  },
  disruptive: true,
  enabled: true,
  lastRunAt: '2026-12-04T22:00:00.000Z',
  nextRunAt: null,
  updatedAt: '2026-12-01T00:00:00.000Z',
};

export const JOB: JobView = {
  id: 'j1',
  recipeId: 'r1',
  recipeName: 'Nocturne',
  recipeVersion: 2,
  status: 'SUCCEEDED',
  trigger: 'manual',
  createdAt: '2026-12-04T22:00:00.000Z',
  startedAt: '2026-12-04T22:00:01.000Z',
  finishedAt: '2026-12-04T22:03:00.000Z',
  errorCode: null,
  cancelRequested: false,
  archiveId: 'ar1',
  steps: [
    {
      position: 0,
      kind: 'files',
      label: 'Archiver « photos » (docs)',
      status: 'OK',
      startedAt: null,
      finishedAt: null,
      detail: { bytes: 2048, files: 3 },
    },
    {
      position: 1,
      kind: 'command',
      label: 'Exécuter la commande « stop »',
      status: 'FAILED',
      startedAt: null,
      finishedAt: null,
      detail: { code: 'command_failed', exitCode: 2, stderrTail: 'boom' },
    },
  ],
};

export const ARCHIVE: ArchiveView = {
  id: 'ar1',
  recipeId: 'r1',
  recipeName: 'Nocturne',
  folderId: 'f1',
  jobId: 'j1',
  name: 'nocturne-20261204T220000Z-abc123.tar.gz.enc',
  bytes: 3_500_000,
  sha256: 'a'.repeat(64),
  encrypted: true,
  protected: false,
  sharingAllowed: true,
  createdAt: '2026-12-04T22:03:00.000Z',
  copies: [
    {
      id: 'c1',
      destinationId: 'd1',
      destinationName: 'Coffre local',
      status: 'OK',
      verifiedAt: null,
    },
    {
      id: 'c2',
      destinationId: 'd2',
      destinationName: 'Miroir',
      status: 'CORRUPT',
      verifiedAt: null,
    },
  ],
};
