import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import type {
  ComplementaryTaskInput,
  FileSourceView,
  RemoteListing,
  DashboardView,
  DirectoryEntry,
  DocumentSummary,
  FolderContactLink,
  FolderDetail,
  FolderSummary,
  ProcedureSummary,
  ReferentSessionInfo,
  SearchResults,
  TaskDetail,
  TaskStatus,
  TaskView,
} from '@relais/contracts';
import { firstValueFrom } from 'rxjs';
import { sourceQuery, type SourceBrowserApi } from './agents-api';
import { toProblem } from './api';

const BASE = '/api/v1/referent';
const seg = encodeURIComponent;

/** Session de la personne de confiance côté client (jamais persistée ; le cookie HttpOnly fait foi). */
@Injectable({ providedIn: 'root' })
export class ReferentStore {
  readonly session = signal<ReferentSessionInfo | null>(null);
  readonly checked = signal(false);
}

/** Client typé de l'espace référent (lot 5). Le jeton CSRF propre à la session est envoyé explicitement. */
@Injectable({ providedIn: 'root' })
export class ReferentApi implements SourceBrowserApi {
  private readonly http = inject(HttpClient);
  private readonly store = inject(ReferentStore);

  private headers(): Record<string, string> {
    const csrf = this.store.session()?.csrfToken;
    return csrf ? { 'X-CSRF-Token': csrf } : {};
  }
  private async call<T>(req: Promise<T>): Promise<T> {
    try {
      return await req;
    } catch (e) {
      throw toProblem(e);
    }
  }
  private get<T>(path: string) {
    return this.call(firstValueFrom(this.http.get<T>(BASE + path)));
  }
  private send<T>(method: 'POST' | 'PATCH', path: string, body: unknown = {}) {
    return this.call(
      firstValueFrom(this.http.request<T>(method, BASE + path, { body, headers: this.headers() })),
    );
  }

  /** Échange le jeton du lien contre une session : le jeton n'est ni conservé ni journalisé. */
  async exchange(token: string): Promise<ReferentSessionInfo> {
    const info = await this.send<ReferentSessionInfo>('POST', '/exchange', { token });
    this.store.session.set(info);
    this.store.checked.set(true);
    return info;
  }
  /** Reprend la session existante (cookie) ; null si absente ou expirée. */
  async restore(): Promise<ReferentSessionInfo | null> {
    try {
      const info = await this.get<ReferentSessionInfo>('/session');
      this.store.session.set(info);
      return info;
    } catch {
      this.store.session.set(null);
      return null;
    } finally {
      this.store.checked.set(true);
    }
  }
  async logout(): Promise<void> {
    try {
      await this.send<void>('POST', '/logout');
    } finally {
      this.store.session.set(null);
    }
  }

  dashboard = () => this.get<DashboardView>('/dashboard');
  folders = async (search?: string) =>
    (
      await this.get<{ folders: FolderSummary[] }>(
        '/folders' + (search ? `?search=${seg(search)}` : ''),
      )
    ).folders;
  folder = (id: string) => this.get<FolderDetail>(`/folders/${seg(id)}`);
  procedures = async (id: string) =>
    (await this.get<{ procedures: ProcedureSummary[] }>(`/folders/${seg(id)}/procedures`))
      .procedures;
  contacts = async (id: string) =>
    (await this.get<{ contacts: FolderContactLink[] }>(`/folders/${seg(id)}/contacts`)).contacts;
  documents = async (id: string) =>
    (await this.get<{ documents: DocumentSummary[] }>(`/folders/${seg(id)}/documents`)).documents;
  documentUrl = (id: string) => `${BASE}/documents/${seg(id)}/content`;
  sources = async (id: string) =>
    (await this.get<{ sources: FileSourceView[] }>(`/folders/${seg(id)}/sources`)).sources;
  listing = (id: string, path: string) =>
    this.get<RemoteListing>(`/sources/${seg(id)}/list${sourceQuery(path)}`);
  contentUrl = (id: string, path: string, inline: boolean) =>
    `${BASE}/sources/${seg(id)}/content${sourceQuery(path, inline)}`;
  thumbUrl = (id: string, path: string) => `${BASE}/sources/${seg(id)}/thumb${sourceQuery(path)}`;
  search = (q: string) => this.get<SearchResults>(`/search?q=${seg(q)}`);
  directory = async () => (await this.get<{ people: DirectoryEntry[] }>('/directory')).people;

  tasks = async (f: { folderId?: string; status?: TaskStatus; mine?: boolean } = {}) => {
    const q = new URLSearchParams();
    if (f.folderId) q.set('folderId', f.folderId);
    if (f.status) q.set('status', f.status);
    if (f.mine) q.set('mine', '1');
    const s = q.toString();
    return (await this.get<{ tasks: TaskView[] }>('/tasks' + (s ? `?${s}` : ''))).tasks;
  };
  task = (id: string) => this.get<TaskDetail>(`/tasks/${seg(id)}`);
  setStatus = (id: string, status: TaskStatus) =>
    this.send<TaskDetail>('PATCH', `/tasks/${seg(id)}/status`, { status });
  comment = (id: string, comment: string) =>
    this.send<TaskDetail>('POST', `/tasks/${seg(id)}/comments`, { comment });
  addTask = (folderId: string, input: ComplementaryTaskInput) =>
    this.send<TaskView>('POST', `/folders/${seg(folderId)}/tasks`, input);

  requestCode = () => this.send<void>('POST', '/otp/request', { action: 'export' });
  verifyCode = (code: string) => this.send<void>('POST', '/otp/verify', { code });
  /** Archive documentaire (ZIP) ; exige un code à usage unique vérifié juste avant. */
  exportArchive = (folderId?: string) =>
    this.call(
      firstValueFrom(
        this.http.post(BASE + '/exports', folderId ? { folderId } : {}, {
          headers: this.headers(),
          responseType: 'blob',
        }),
      ),
    );
}
