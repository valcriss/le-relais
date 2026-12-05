import type {
  ContactSummary,
  DocumentSummary,
  FolderDetail,
  FolderSummary,
  MovePreview,
  ProcedureSummary,
  TemplateSpec,
  TrustedUserSummary,
} from '@relais/contracts';
import { TEMPLATES } from '@relais/contracts';
import { ApiProblem } from '../../core/api';
import type { FoldersApi } from '../../core/folders-api';

/** Données synthétiques et doublure de l'API pour les tests des composants (aucun appel réseau). */
export const SUMMARIES: FolderSummary[] = [
  {
    id: 'r1',
    parentId: null,
    template: 'server',
    name: 'Serveur A',
    icon: 'server',
    position: 0,
    priority: 'critical',
  },
  {
    id: 'c1',
    parentId: 'r1',
    template: 'generic',
    name: 'Enfant 1',
    icon: 'inconnue',
    position: 0,
    priority: 'high',
  },
  {
    id: 'r2',
    parentId: null,
    template: 'documents',
    name: 'Papiers',
    icon: 'files',
    position: 1,
    priority: 'normal',
  },
];

export const DETAIL: FolderDetail = {
  ...SUMMARIES[0]!,
  description: 'Description',
  instructions: '# Consignes',
  lastVerifiedAt: '2026-12-01T00:00:00.000Z',
  config: { hoster: 'OVH' },
  bitwardenRefs: ['ref-1'],
  version: 3,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  rootId: 'r1',
  path: [{ id: 'r1', name: 'Serveur A' }],
  childCount: 1,
};

export const CONTACT: ContactSummary = {
  id: 'k1',
  name: 'Alex Martin',
  company: 'Hébergeur',
  role: 'Support',
  emails: ['alex@exemple.test'],
  phone: '0102030405',
  address: '',
  notes: '',
};

export const PROCEDURE: ProcedureSummary = {
  id: 'p1',
  folderId: 'r1',
  kind: 'restore',
  title: 'Restauration',
  body: '1. Arrêter',
  lastVerifiedAt: null,
  updatedAt: '2026-12-01T00:00:00.000Z',
};

export const DOCUMENT: DocumentSummary = {
  id: 'd1',
  folderId: 'r1',
  name: 'Contrat.pdf',
  mimeType: 'application/pdf',
  size: 2048,
  sha256: 'abc',
  createdAt: '2026-12-01T00:00:00.000Z',
  previewable: true,
};

export const PERSON: TrustedUserSummary = { id: 't1', displayName: 'Alice', label: 'Conjointe' };

export const NO_CHANGE: MovePreview = {
  changes: [],
  removedGrants: [],
  movedFolders: 1,
  documents: 0,
  requiresConfirmation: false,
};

export const problem = (code = 'x', message = 'Échec simulé.') =>
  new ApiProblem(409, code, message);

export type FoldersApiMock = { [K in keyof FoldersApi]: ReturnType<typeof vi.fn> };

/** Doublure complète de l'API : chaque méthode réussit par défaut ; surcharger au besoin. */
export function foldersApi(over: Partial<Record<keyof FoldersApi, unknown>> = {}): FoldersApiMock {
  const templates: TemplateSpec[] = [...TEMPLATES];
  return {
    templates: vi.fn().mockResolvedValue(templates),
    folders: vi.fn().mockResolvedValue(SUMMARIES),
    folder: vi.fn().mockResolvedValue(DETAIL),
    createFolder: vi.fn().mockResolvedValue({ ...DETAIL, id: 'new' }),
    updateFolder: vi.fn().mockResolvedValue({ ...DETAIL, version: 4, name: 'Renommé' }),
    deleteFolder: vi.fn().mockResolvedValue(undefined),
    movePreview: vi.fn().mockResolvedValue(NO_CHANGE),
    moveFolder: vi.fn().mockResolvedValue(NO_CHANGE),
    trustedUsers: vi.fn().mockResolvedValue([PERSON]),
    createTrusted: vi.fn().mockResolvedValue(PERSON),
    deleteTrusted: vi.fn().mockResolvedValue(undefined),
    grants: vi.fn().mockResolvedValue({ rootId: 'r1', trustedUserIds: ['t1'] }),
    setGrants: vi.fn().mockResolvedValue({ rootId: 'r1', trustedUserIds: [] }),
    previewFor: vi.fn().mockResolvedValue([SUMMARIES[0]]),
    contacts: vi.fn().mockResolvedValue([CONTACT]),
    createContact: vi.fn().mockResolvedValue(CONTACT),
    updateContact: vi.fn().mockResolvedValue(CONTACT),
    deleteContact: vi.fn().mockResolvedValue(undefined),
    folderContacts: vi.fn().mockResolvedValue([]),
    linkContact: vi.fn().mockResolvedValue(undefined),
    unlinkContact: vi.fn().mockResolvedValue(undefined),
    procedures: vi.fn().mockResolvedValue([PROCEDURE]),
    createProcedure: vi.fn().mockResolvedValue(PROCEDURE),
    updateProcedure: vi.fn().mockResolvedValue(PROCEDURE),
    deleteProcedure: vi.fn().mockResolvedValue(undefined),
    documents: vi.fn().mockResolvedValue([DOCUMENT]),
    uploadDocument: vi.fn().mockResolvedValue(DOCUMENT),
    renameDocument: vi.fn().mockResolvedValue(DOCUMENT),
    deleteDocument: vi.fn().mockResolvedValue(undefined),
    contentUrl: vi.fn(
      (id: string, inline: boolean) =>
        `/api/v1/documents/${id}/content${inline ? '?inline=1' : ''}`,
    ),
    documentText: vi.fn().mockResolvedValue('contenu'),
    ...over,
  } as FoldersApiMock;
}

export const dialogsMock = (over: Record<string, unknown> = {}) => ({
  confirm: vi.fn().mockResolvedValue(true),
  withReauth: vi.fn(async (action: () => Promise<unknown>) => action()),
  ...over,
});
