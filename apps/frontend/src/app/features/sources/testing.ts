import type { AgentView, FileSourceView, RemoteListing } from '@relais/contracts';
import type { SourceBrowserApi } from '../../core/agents-api';

/** Données synthétiques pour les tests des composants de fichiers distants (aucun appel réseau). */
export const SOURCE: FileSourceView = {
  id: 's1',
  folderId: 'r1',
  name: 'Photos',
  agentId: 'a1',
  agentName: 'Serveur A',
  resourceId: 'media',
  resourceLabel: 'Médias',
  subPath: 'famille',
  agentStatus: 'online',
  lastSeenAt: '2026-12-05T08:00:00.000Z',
};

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
      id: 'media',
      kind: 'files',
      label: 'Médias',
      available: true,
      freeBytes: 2048,
      disruptive: false,
    },
  ],
};

export const LISTING: RemoteListing = {
  path: '',
  truncated: false,
  entries: [
    {
      name: 'vacances',
      type: 'dir',
      size: 0,
      modifiedAt: '2026-12-01T10:00:00.000Z',
      mimeType: 'inode/directory',
      previewable: false,
      thumbnail: false,
    },
    {
      name: 'plage.jpg',
      type: 'file',
      size: 2048,
      modifiedAt: '2026-12-02T10:00:00.000Z',
      mimeType: 'image/jpeg',
      previewable: true,
      thumbnail: true,
    },
    {
      name: 'notes.txt',
      type: 'file',
      size: 12,
      modifiedAt: '2026-12-03T10:00:00.000Z',
      mimeType: 'text/plain',
      previewable: true,
      thumbnail: false,
    },
    {
      name: 'archive.bin',
      type: 'file',
      size: 3 * 1024 * 1024,
      modifiedAt: '2026-12-04T10:00:00.000Z',
      mimeType: 'application/octet-stream',
      previewable: false,
      thumbnail: false,
    },
  ],
};

export type BrowserApiMock = { [K in keyof SourceBrowserApi]: ReturnType<typeof vi.fn> };

export function browserApi(over: Partial<Record<keyof SourceBrowserApi, unknown>> = {}) {
  return {
    listing: vi.fn().mockResolvedValue(LISTING),
    contentUrl: vi.fn(
      (id: string, path: string, inline: boolean) => `/c/${id}/${path}${inline ? '?inline=1' : ''}`,
    ),
    thumbUrl: vi.fn((id: string, path: string) => `/t/${id}/${path}`),
    ...over,
  } as unknown as SourceBrowserApi & BrowserApiMock;
}
