import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  TaskDefinitionInput,
  TaskDefinitionView,
  TrustedEmailView,
  TrustedProfileRequest,
  TrustedUserDetail,
} from '@relais/contracts';
import { firstValueFrom } from 'rxjs';
import { toProblem } from './api';

const BASE = '/api/v1';
const seg = encodeURIComponent;

/** Client typé : personnes de confiance (adresses, liens, sessions) et définitions de tâches (lot 5, admin). */
@Injectable({ providedIn: 'root' })
export class TrustedApi {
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

  detail = (id: string) => this.get<TrustedUserDetail>(`/trusted-users/${seg(id)}`);
  updateProfile = (id: string, p: TrustedProfileRequest) =>
    this.patch<TrustedUserDetail>(`/trusted-users/${seg(id)}`, p);
  addEmail = (id: string, email: string) =>
    this.post<TrustedEmailView>(`/trusted-users/${seg(id)}/emails`, { email });
  resendCode = (id: string, emailId: string) =>
    this.post<void>(`/trusted-users/${seg(id)}/emails/${seg(emailId)}/resend`);
  verifyEmail = (id: string, emailId: string, code: string) =>
    this.post<TrustedEmailView>(`/trusted-users/${seg(id)}/emails/${seg(emailId)}/verify`, {
      code,
    });
  removeEmail = (id: string, emailId: string) =>
    this.del<void>(`/trusted-users/${seg(id)}/emails/${seg(emailId)}`);
  regenerateLink = (id: string, emailId: string) =>
    this.post<TrustedEmailView>(`/trusted-users/${seg(id)}/emails/${seg(emailId)}/link/regenerate`);
  revokeLink = (id: string, emailId: string) =>
    this.post<TrustedEmailView>(`/trusted-users/${seg(id)}/emails/${seg(emailId)}/link/revoke`);
  revokeSessions = (id: string) =>
    this.post<{ revoked: number }>(`/trusted-users/${seg(id)}/revoke-sessions`);

  taskDefinitions = async (folderId: string) =>
    (await this.get<{ tasks: TaskDefinitionView[] }>(`/folders/${seg(folderId)}/tasks`)).tasks;
  createTask = (folderId: string, t: TaskDefinitionInput) =>
    this.post<TaskDefinitionView>(`/folders/${seg(folderId)}/tasks`, t);
  updateTask = (id: string, t: Partial<TaskDefinitionInput>) =>
    this.patch<TaskDefinitionView>(`/task-definitions/${seg(id)}`, t);
  deleteTask = (id: string) => this.del<void>(`/task-definitions/${seg(id)}`);
}
