import type {
  DashboardView,
  DirectoryEntry,
  DocumentSummary,
  FolderContactLink,
  FolderDetail,
  ProcedureSummary,
  ReferentSessionInfo,
  TaskDetail,
  TaskView,
} from '@relais/contracts';
import { ApiProblem } from '../../core/api';
import type { ReferentApi } from '../../core/referent-api';

/** Données synthétiques et doublure de l'API référent : aucun appel réseau, aucune personne réelle. */
export const SESSION: ReferentSessionInfo = {
  displayName: 'Alice Exemple',
  firstName: 'Alice',
  welcomeMessage: 'Merci de votre aide.',
  email: 'a***@exemple.test',
  ownerFirstName: 'Camille',
  activatedAt: '2026-12-01T08:00:00.000Z',
  expiresAt: '2026-12-02T08:00:00.000Z',
  csrfToken: 'csrf-synthetique',
};

export const TASK: TaskView = {
  id: 'i1',
  folderId: 'f1',
  folderName: 'Dossier A',
  title: 'Prévenir la banque',
  description: 'Appeler le conseiller.',
  priority: 'high',
  status: 'TODO',
  dueAt: '2026-12-03T08:00:00.000Z',
  complementary: false,
  assignedToMe: true,
  assigneeName: 'Alice Exemple',
  blockedBy: [{ id: 'i0', title: 'Étape préalable' }],
  hiddenBlockers: 2,
};

export const TASK_DETAIL: TaskDetail = {
  ...TASK,
  events: [
    {
      at: '2026-12-01T09:00:00.000Z',
      actor: 'Alice Exemple',
      type: 'status',
      fromStatus: 'TODO',
      toStatus: 'IN_PROGRESS',
      comment: null,
    },
    {
      at: '2026-12-01T10:00:00.000Z',
      actor: 'Bob Exemple',
      type: 'comment',
      fromStatus: null,
      toStatus: null,
      comment: 'Fait.',
    },
  ],
};

export const DASHBOARD: DashboardView = {
  ownerFirstName: 'Camille',
  activatedAt: '2026-12-01T08:00:00.000Z',
  folders: 2,
  tasks: { TODO: 3, IN_PROGRESS: 1, WAITING: 0, BLOCKED: 0, DONE: 1, DROPPED: 0 },
  mine: 1,
  progress: 20,
  priority: [TASK],
};

export const FOLDER = {
  id: 'f1',
  parentId: null,
  template: 'generic',
  name: 'Dossier A',
  icon: 'folder',
  position: 0,
  priority: 'normal',
  description: 'Description A',
  instructions: 'Instructions **A**',
  lastVerifiedAt: null,
  config: {},
  bitwardenRefs: ['coffre-a'],
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  rootId: 'f1',
  path: [{ id: 'f1', name: 'Dossier A' }],
  childCount: 0,
} as unknown as FolderDetail;

export const PROCEDURE = {
  id: 'p1',
  folderId: 'f1',
  kind: 'install',
  title: 'Procédure A',
  body: 'Étapes',
  lastVerifiedAt: null,
  updatedAt: '2026-01-01T00:00:00.000Z',
} as unknown as ProcedureSummary;

export const CONTACTS = [
  {
    contact: {
      id: 'c1',
      name: 'Hébergeur',
      company: 'Société',
      role: '',
      emails: ['h@exemple.test'],
      phone: '0102030405',
      notes: '',
    },
    role: 'Support',
    priority: 1,
    circumstances: 'En cas de panne',
  },
  {
    contact: { id: 'c2', name: 'Seul', company: '', role: '', emails: [], phone: '', notes: '' },
    role: '',
    priority: 2,
    circumstances: '',
  },
] as unknown as FolderContactLink[];

export const DOCUMENTS = [
  {
    id: 'd1',
    folderId: 'f1',
    name: 'a.txt',
    mimeType: 'text/plain',
    size: 10,
    sha256: 'x',
    createdAt: '',
    previewable: false,
  },
  {
    id: 'd2',
    folderId: 'f1',
    name: 'b.pdf',
    mimeType: 'application/pdf',
    size: 5000,
    sha256: 'x',
    createdAt: '',
    previewable: true,
  },
  {
    id: 'd3',
    folderId: 'f1',
    name: 'c.bin',
    mimeType: 'application/octet-stream',
    size: 3_000_000,
    sha256: 'x',
    createdAt: '',
    previewable: false,
  },
] as DocumentSummary[];

export const PEOPLE: DirectoryEntry[] = [
  {
    id: 't1',
    displayName: 'Alice Exemple',
    label: 'Famille',
    phone: '0102030405',
    emails: ['a@exemple.test'],
    self: true,
  },
  { id: 't2', displayName: 'Bob Exemple', label: null, phone: null, emails: [], self: false },
];

export const problem = (code = 'x', message = 'Échec simulé.', status = 409) =>
  new ApiProblem(status, code, message);

export type ReferentApiMock = { [K in keyof ReferentApi]: ReturnType<typeof vi.fn> };

export function referentApi(
  over: Partial<Record<keyof ReferentApi, unknown>> = {},
): ReferentApiMock {
  return {
    exchange: vi.fn().mockResolvedValue(SESSION),
    restore: vi.fn().mockResolvedValue(SESSION),
    logout: vi.fn().mockResolvedValue(undefined),
    dashboard: vi.fn().mockResolvedValue(DASHBOARD),
    folders: vi.fn().mockResolvedValue([{ id: 'f1', name: 'Dossier A' }]),
    folder: vi.fn().mockResolvedValue(FOLDER),
    procedures: vi.fn().mockResolvedValue([PROCEDURE]),
    contacts: vi.fn().mockResolvedValue(CONTACTS),
    documents: vi.fn().mockResolvedValue(DOCUMENTS),
    sources: vi.fn().mockResolvedValue([]),
    listing: vi.fn().mockResolvedValue({ path: '', entries: [], truncated: false }),
    contentUrl: vi.fn(
      (id: string, path: string) => `/api/v1/referent/sources/${id}/content?path=${path}`,
    ),
    thumbUrl: vi.fn(
      (id: string, path: string) => `/api/v1/referent/sources/${id}/thumb?path=${path}`,
    ),
    documentUrl: vi.fn((id: string) => `/api/v1/referent/documents/${id}/content`),
    search: vi
      .fn()
      .mockResolvedValue({ folders: [], procedures: [], documents: [], contacts: [], tasks: [] }),
    directory: vi.fn().mockResolvedValue(PEOPLE),
    tasks: vi.fn().mockResolvedValue([TASK]),
    task: vi.fn().mockResolvedValue(TASK_DETAIL),
    setStatus: vi.fn().mockResolvedValue({ ...TASK_DETAIL, status: 'IN_PROGRESS' }),
    comment: vi.fn().mockResolvedValue(TASK_DETAIL),
    addTask: vi.fn().mockResolvedValue({ ...TASK, id: 'i2', title: 'Appeler le notaire' }),
    requestCode: vi.fn().mockResolvedValue(undefined),
    verifyCode: vi.fn().mockResolvedValue(undefined),
    exportArchive: vi.fn().mockResolvedValue(new Blob(['zip'])),
    ...over,
  } as ReferentApiMock;
}
