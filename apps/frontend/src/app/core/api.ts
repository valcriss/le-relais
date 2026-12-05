import { HttpClient, HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  LockdownStatus,
  LoginEventSummary,
  LoginResponse,
  PasskeyOptionsResponse,
  PasskeySummary,
  RecoveryCodesResponse,
  RecoveryCodesStatus,
  SessionInfo,
  SessionSummary,
  SetupProgress,
  SetupStartRequest,
  SetupStartResponse,
  SetupStatus,
} from '@relais/contracts';
import { firstValueFrom } from 'rxjs';
import { SessionStore } from './session.store';

const BASE = '/api/v1';

/** Erreur d'API normalisée : code stable et message français sans détail sensible. */
export class ApiProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function toProblem(e: unknown): ApiProblem {
  if (e instanceof ApiProblem) return e;
  if (e instanceof HttpErrorResponse) {
    const body = e.error as { code?: unknown; message?: unknown } | null;
    if (typeof body?.code === 'string' && typeof body.message === 'string') {
      return new ApiProblem(e.status, body.code, body.message);
    }
    return new ApiProblem(
      e.status,
      'network',
      e.status === 0 ? 'Le serveur est injoignable.' : 'Une erreur est survenue.',
    );
  }
  return new ApiProblem(0, 'unknown', 'Une erreur est survenue.');
}

/** Ajoute le jeton CSRF aux mutations vers l'API. */
export const csrfInterceptor: HttpInterceptorFn = (req, next) => {
  const csrf = inject(SessionStore).csrf();
  if (
    csrf &&
    req.url.startsWith(BASE) &&
    req.method !== 'GET' &&
    !req.headers.has('X-CSRF-Token')
  ) {
    return next(req.clone({ setHeaders: { 'X-CSRF-Token': csrf } }));
  }
  return next(req);
};

/** Client typé de l'API d'identité. Toute erreur est convertie en ApiProblem. */
@Injectable({ providedIn: 'root' })
export class AuthApi {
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
  private del<T>(path: string) {
    return this.call(firstValueFrom(this.http.delete<T>(BASE + path)));
  }

  // Assistant d'installation
  setupStatus = () => this.get<SetupStatus>('/setup/status');
  setupStart = (r: SetupStartRequest) => this.post<SetupStartResponse>('/setup/start', r);
  setupProgress = () => this.get<SetupProgress>('/setup/progress');
  setupTotp = (code: string) => this.post<void>('/setup/totp', { code });
  setupPasskeyOptions = () => this.post<PasskeyOptionsResponse>('/setup/passkey/options');
  setupPasskeyVerify = (response: unknown, name?: string) =>
    this.post<PasskeySummary>('/setup/passkey/verify', { response, ...(name ? { name } : {}) });
  setupRecoveryCodes = () => this.post<RecoveryCodesResponse>('/setup/recovery-codes');
  setupComplete = () => this.post<{ csrfToken: string }>('/setup/complete');

  // Session et connexion
  session = () => this.get<SessionInfo>('/auth/session');
  login = (email: string, password: string) =>
    this.post<LoginResponse>('/auth/login', { email, password });
  totp = (code: string) => this.post<{ csrfToken: string }>('/auth/totp', { code });
  recovery = (code: string) => this.post<{ csrfToken: string }>('/auth/recovery', { code });
  passkeyOptions = () => this.post<PasskeyOptionsResponse>('/auth/passkey/options');
  passkeyVerify = (response: unknown) =>
    this.post<{ csrfToken: string }>('/auth/passkey/verify', { response });
  stepUp = (code: string) => this.post<void>('/auth/step-up', { code });
  logout = () => this.post<void>('/auth/logout');

  // Centre de sécurité
  sessions = () => this.get<SessionSummary[]>('/auth/sessions');
  revokeSession = (id: string) => this.del<void>(`/auth/sessions/${encodeURIComponent(id)}`);
  revokeOthers = () => this.post<{ revoked: number }>('/auth/sessions/revoke-all');
  passkeys = () => this.get<PasskeySummary[]>('/auth/passkeys');
  addPasskeyOptions = () => this.post<PasskeyOptionsResponse>('/auth/passkeys/options');
  addPasskeyVerify = (response: unknown, name?: string) =>
    this.post<PasskeySummary>('/auth/passkeys/verify', { response, ...(name ? { name } : {}) });
  removePasskey = (id: string) => this.del<void>(`/auth/passkeys/${encodeURIComponent(id)}`);
  recoveryStatus = () => this.get<RecoveryCodesStatus>('/auth/recovery-codes');
  regenerateRecovery = () => this.post<RecoveryCodesResponse>('/auth/recovery-codes/regenerate');
  loginHistory = () => this.get<LoginEventSummary[]>('/auth/login-history');
  lockdown = () => this.get<LockdownStatus>('/security/lockdown');
  activateLockdown = () => this.post<LockdownStatus>('/security/lockdown');
  liftLockdown = () => this.del<LockdownStatus>('/security/lockdown');
}
