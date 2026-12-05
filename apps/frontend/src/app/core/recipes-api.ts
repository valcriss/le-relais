import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  ArchiveKey,
  ArchiveView,
  DestinationView,
  JobView,
  RecipeDefinition,
  RecipeView,
  ShareCreated,
  ShareView,
} from '@relais/contracts';
import { firstValueFrom } from 'rxjs';
import { toProblem } from './api';

const BASE = '/api/v1';
const seg = encodeURIComponent;

/** Client typé du lot 7 : recettes, exécutions, archives, destinations et partages (administrateur). */
@Injectable({ providedIn: 'root' })
export class RecipesApi {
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
  private put<T>(p: string, body: unknown) {
    return this.call(firstValueFrom(this.http.put<T>(BASE + p, body)));
  }
  private patch<T>(p: string, body: unknown) {
    return this.call(firstValueFrom(this.http.patch<T>(BASE + p, body)));
  }
  private del<T>(p: string) {
    return this.call(firstValueFrom(this.http.delete<T>(BASE + p)));
  }

  destinations = async () =>
    (await this.get<{ destinations: DestinationView[] }>('/destinations')).destinations;
  createDestination = (d: { name: string; agentId: string; resourceId: string }) =>
    this.post<DestinationView>('/destinations', d);
  deleteDestination = (id: string) => this.del<void>(`/destinations/${seg(id)}`);

  recipes = async (folderId: string) =>
    (await this.get<{ recipes: RecipeView[] }>(`/folders/${seg(folderId)}/recipes`)).recipes;
  createRecipe = (
    folderId: string,
    r: { name: string; agentId: string; definition: RecipeDefinition },
  ) => this.post<RecipeView>(`/folders/${seg(folderId)}/recipes`, r);
  updateRecipe = (id: string, r: { name: string; definition: RecipeDefinition }) =>
    this.put<RecipeView>(`/recipes/${seg(id)}`, r);
  deleteRecipe = (id: string) => this.del<void>(`/recipes/${seg(id)}`);
  run = (id: string) => this.post<JobView>(`/recipes/${seg(id)}/run`);
  jobs = async (recipeId: string) =>
    (await this.get<{ jobs: JobView[] }>(`/recipes/${seg(recipeId)}/jobs`)).jobs;
  job = (id: string) => this.get<JobView>(`/jobs/${seg(id)}`);
  cancel = (id: string) => this.post<JobView>(`/jobs/${seg(id)}/cancel`);

  archives = async (folderId: string) =>
    (await this.get<{ archives: ArchiveView[] }>(`/folders/${seg(folderId)}/archives`)).archives;
  verify = (id: string) => this.post<ArchiveView>(`/archives/${seg(id)}/verify`);
  setProtected = (id: string, value: boolean) =>
    this.patch<ArchiveView>(`/archives/${seg(id)}`, { protected: value });
  deleteArchive = (id: string) => this.del<void>(`/archives/${seg(id)}`);
  key = (id: string) => this.post<ArchiveKey>(`/archives/${seg(id)}/key`);
  downloadUrl = (id: string) => `${BASE}/archives/${seg(id)}/download`;
  /** Sonde d'un octet : déclenche la demande de ré-authentification avant le vrai téléchargement. */
  probeDownload = async (id: string) => {
    await this.call(
      firstValueFrom(
        this.http.get(this.downloadUrl(id), {
          headers: { Range: 'bytes=0-0' },
          responseType: 'blob',
        }),
      ),
    );
  };

  shares = async (archiveId: string) =>
    (await this.get<{ shares: ShareView[] }>(`/archives/${seg(archiveId)}/shares`)).shares;
  createShare = (archiveId: string, s: { ttlHours: number; maxDownloads: number }) =>
    this.post<ShareCreated>(`/archives/${seg(archiveId)}/shares`, s);
  revokeShare = (id: string) => this.del<void>(`/shares/${seg(id)}`);
}
