import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  ContactInput,
  ContactSummary,
  DocumentSummary,
  FolderContactLink,
  FolderContactRequest,
  FolderCreateRequest,
  FolderDetail,
  FolderMoveRequest,
  FolderSummary,
  FolderUpdateRequest,
  MovePreview,
  ProcedureInput,
  ProcedureSummary,
  RootGrantsResponse,
  TemplateSpec,
  TrustedUserSummary,
} from '@relais/contracts';
import { firstValueFrom } from 'rxjs';
import { toProblem } from './api';

const BASE = '/api/v1';

/** Client typé de l'API des dossiers (lot 3). Toute erreur est convertie en ApiProblem. */
@Injectable({ providedIn: 'root' })
export class FoldersApi {
  private readonly http = inject(HttpClient);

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
  private post<T>(path: string, body: unknown = {}) {
    return this.call(firstValueFrom(this.http.post<T>(BASE + path, body)));
  }
  private put<T>(path: string, body: unknown = {}) {
    return this.call(firstValueFrom(this.http.put<T>(BASE + path, body)));
  }
  private patch<T>(path: string, body: unknown) {
    return this.call(firstValueFrom(this.http.patch<T>(BASE + path, body)));
  }
  private del<T>(path: string) {
    return this.call(firstValueFrom(this.http.delete<T>(BASE + path)));
  }

  // Dossiers
  templates = async () => (await this.get<{ templates: TemplateSpec[] }>('/templates')).templates;
  folders = async (search = '') =>
    (
      await this.get<{ folders: FolderSummary[] }>(
        `/folders?limit=500${search ? `&search=${encodeURIComponent(search)}` : ''}`,
      )
    ).folders;
  folder = (id: string) => this.get<FolderDetail>(`/folders/${encodeURIComponent(id)}`);
  createFolder = (body: FolderCreateRequest) => this.post<FolderDetail>('/folders', body);
  updateFolder = (id: string, body: FolderUpdateRequest) =>
    this.patch<FolderDetail>(`/folders/${encodeURIComponent(id)}`, body);
  deleteFolder = (id: string) => this.del<void>(`/folders/${encodeURIComponent(id)}`);
  movePreview = (id: string, parentId: string | null) =>
    this.post<MovePreview>(`/folders/${encodeURIComponent(id)}/move-preview`, { parentId });
  moveFolder = (id: string, body: FolderMoveRequest) =>
    this.post<MovePreview>(`/folders/${encodeURIComponent(id)}/move`, body);

  // Personnes de confiance et ACL de racine
  trustedUsers = async () =>
    (await this.get<{ trustedUsers: TrustedUserSummary[] }>('/trusted-users')).trustedUsers;
  createTrusted = (displayName: string) =>
    this.post<TrustedUserSummary>('/trusted-users', { displayName });
  deleteTrusted = (id: string) => this.del<void>(`/trusted-users/${encodeURIComponent(id)}`);
  grants = (rootId: string) =>
    this.get<RootGrantsResponse>(`/roots/${encodeURIComponent(rootId)}/grants`);
  setGrants = (rootId: string, trustedUserIds: string[]) =>
    this.put<RootGrantsResponse>(`/roots/${encodeURIComponent(rootId)}/grants`, {
      trustedUserIds,
    });
  previewFor = async (trustedUserId: string) =>
    (
      await this.get<{ folders: FolderSummary[] }>(
        `/admin/preview/${encodeURIComponent(trustedUserId)}`,
      )
    ).folders;

  // Contacts
  contacts = async () => (await this.get<{ contacts: ContactSummary[] }>('/contacts')).contacts;
  createContact = (body: ContactInput) => this.post<ContactSummary>('/contacts', body);
  updateContact = (id: string, body: Partial<ContactInput>) =>
    this.patch<ContactSummary>(`/contacts/${encodeURIComponent(id)}`, body);
  deleteContact = (id: string) => this.del<void>(`/contacts/${encodeURIComponent(id)}`);
  folderContacts = async (folderId: string) =>
    (
      await this.get<{ contacts: FolderContactLink[] }>(
        `/folders/${encodeURIComponent(folderId)}/contacts`,
      )
    ).contacts;
  linkContact = (folderId: string, contactId: string, body: FolderContactRequest) =>
    this.put<void>(
      `/folders/${encodeURIComponent(folderId)}/contacts/${encodeURIComponent(contactId)}`,
      body,
    );
  unlinkContact = (folderId: string, contactId: string) =>
    this.del<void>(
      `/folders/${encodeURIComponent(folderId)}/contacts/${encodeURIComponent(contactId)}`,
    );

  // Procédures
  procedures = async (folderId: string) =>
    (
      await this.get<{ procedures: ProcedureSummary[] }>(
        `/folders/${encodeURIComponent(folderId)}/procedures`,
      )
    ).procedures;
  createProcedure = (folderId: string, body: ProcedureInput) =>
    this.post<ProcedureSummary>(`/folders/${encodeURIComponent(folderId)}/procedures`, body);
  updateProcedure = (id: string, body: Partial<ProcedureInput>) =>
    this.patch<ProcedureSummary>(`/procedures/${encodeURIComponent(id)}`, body);
  deleteProcedure = (id: string) => this.del<void>(`/procedures/${encodeURIComponent(id)}`);

  // Documents internes
  documents = async (folderId: string) =>
    (
      await this.get<{ documents: DocumentSummary[] }>(
        `/folders/${encodeURIComponent(folderId)}/documents`,
      )
    ).documents;
  uploadDocument = (folderId: string, file: File) =>
    this.call(
      firstValueFrom(
        this.http.post<DocumentSummary>(
          `${BASE}/folders/${encodeURIComponent(folderId)}/documents`,
          file,
          {
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-File-Name': encodeURIComponent(file.name),
            },
          },
        ),
      ),
    );
  renameDocument = (id: string, name: string) =>
    this.patch<DocumentSummary>(`/documents/${encodeURIComponent(id)}`, { name });
  deleteDocument = (id: string) => this.del<void>(`/documents/${encodeURIComponent(id)}`);
  /** Adresse du contenu (même origine, cookie de session) : aperçu intégré ou téléchargement. */
  contentUrl = (id: string, inline: boolean) =>
    `${BASE}/documents/${encodeURIComponent(id)}/content${inline ? '?inline=1' : ''}`;
  documentText = (id: string) =>
    this.call(firstValueFrom(this.http.get(this.contentUrl(id, true), { responseType: 'text' })));
}
