import { Injectable, computed, signal } from '@angular/core';
import type { SessionStage } from '@relais/contracts';

export type SessionStatus = 'unknown' | 'anonymous' | SessionStage;

/** État de session côté client : niveau d'authentification et jeton CSRF (jamais persisté). */
@Injectable({ providedIn: 'root' })
export class SessionStore {
  readonly status = signal<SessionStatus>('unknown');
  readonly csrf = signal<string | null>(null);
  readonly authenticated = computed(() => this.status() === 'full');

  set(status: SessionStatus, csrf: string | null): void {
    this.status.set(status);
    this.csrf.set(csrf);
  }

  clear(): void {
    this.set('anonymous', null);
  }
}
