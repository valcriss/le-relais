import { Injectable, inject } from '@angular/core';
import { AuthApi } from './api';
import { SessionStore } from './session.store';

/** Synchronise l'état de session client avec le serveur (le cookie reste HttpOnly, invisible du JS). */
@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly api = inject(AuthApi);
  private readonly store = inject(SessionStore);

  async refresh(): Promise<void> {
    try {
      const info = await this.api.session();
      if (info.stage) this.store.set(info.stage, info.csrfToken ?? null);
      else this.store.clear();
    } catch {
      this.store.clear();
    }
  }

  async logout(): Promise<void> {
    try {
      await this.api.logout();
    } finally {
      this.store.clear();
    }
  }
}
