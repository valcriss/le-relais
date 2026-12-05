import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  AgentView,
  EnrollmentCreated,
  FileSourceView,
  RemoteListing,
} from '@relais/contracts';
import { firstValueFrom } from 'rxjs';
import { toProblem } from './api';

const BASE = '/api/v1';
const seg = encodeURIComponent;

/** Lecture des sources de fichiers : mêmes opérations pour l'administrateur et pour la personne de confiance. */
export interface SourceBrowserApi {
  listing(sourceId: string, path: string): Promise<RemoteListing>;
  contentUrl(sourceId: string, path: string, inline: boolean): string;
  thumbUrl(sourceId: string, path: string): string;
}

export const sourceQuery = (path: string, inline?: boolean): string =>
  `?path=${seg(path)}${inline === undefined ? '' : `&inline=${inline ? '1' : '0'}`}`;

/** Client typé : agents, enrôlement et sources de fichiers (lot 6, administrateur). */
@Injectable({ providedIn: 'root' })
export class AgentsApi implements SourceBrowserApi {
  private readonly http = inject(HttpClient);

  private async call<T>(req: Promise<T>): Promise<T> {
    try {
      return await req;
    } catch (e) {
      throw toProblem(e);
    }
  }
  private get<T>(p: string) {
    return this.call(firstValueFrom(this.http.get<T>(BASE + p)));
  }
  private post<T>(p: string, body: unknown = {}) {
    return this.call(firstValueFrom(this.http.post<T>(BASE + p, body)));
  }
  private patch<T>(p: string, body: unknown) {
    return this.call(firstValueFrom(this.http.patch<T>(BASE + p, body)));
  }
  private del<T>(p: string) {
    return this.call(firstValueFrom(this.http.delete<T>(BASE + p)));
  }

  agents = async () => (await this.get<{ agents: AgentView[] }>('/agents')).agents;
  agent = (id: string) => this.get<AgentView>(`/agents/${seg(id)}`);
  createEnrollment = (name: string) => this.post<EnrollmentCreated>('/agents/enrollment', { name });
  revoke = (id: string) => this.post<AgentView>(`/agents/${seg(id)}/revoke`);
  deleteAgent = (id: string) => this.del<void>(`/agents/${seg(id)}`);

  sources = async (folderId: string) =>
    (await this.get<{ sources: FileSourceView[] }>(`/folders/${seg(folderId)}/sources`)).sources;
  createSource = (
    folderId: string,
    s: { name: string; agentId: string; resourceId: string; subPath?: string },
  ) => this.post<FileSourceView>(`/folders/${seg(folderId)}/sources`, s);
  updateSource = (id: string, s: { name?: string; subPath?: string }) =>
    this.patch<FileSourceView>(`/sources/${seg(id)}`, s);
  deleteSource = (id: string) => this.del<void>(`/sources/${seg(id)}`);

  listing = (id: string, path: string) =>
    this.get<RemoteListing>(`/sources/${seg(id)}/list${sourceQuery(path)}`);
  contentUrl = (id: string, path: string, inline: boolean) =>
    `${BASE}/sources/${seg(id)}/content${sourceQuery(path, inline)}`;
  thumbUrl = (id: string, path: string) => `${BASE}/sources/${seg(id)}/thumb${sourceQuery(path)}`;
}
