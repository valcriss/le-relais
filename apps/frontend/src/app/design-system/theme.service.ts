import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, signal } from '@angular/core';

export type ThemePreference = 'light' | 'dark' | 'system';
export const THEME_STORAGE_KEY = 'relais.theme';
const VALID: readonly ThemePreference[] = ['light', 'dark', 'system'];

/** Préférence de thème clair/sombre/système, persistée localement et appliquée sur <html>. */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly doc = inject(DOCUMENT);
  private readonly media = this.doc.defaultView?.matchMedia?.('(prefers-color-scheme: dark)');
  private readonly systemDark = signal(this.media?.matches ?? false);

  readonly preference = signal<ThemePreference>(this.read());
  readonly effective = computed<'light' | 'dark'>(() => {
    const p = this.preference();
    return p === 'system' ? (this.systemDark() ? 'dark' : 'light') : p;
  });

  constructor() {
    this.media?.addEventListener('change', (e) => {
      this.systemDark.set(e.matches);
      this.apply();
    });
    this.apply();
  }

  set(preference: ThemePreference): void {
    this.preference.set(preference);
    try {
      this.doc.defaultView?.localStorage.setItem(THEME_STORAGE_KEY, preference);
    } catch {
      // stockage indisponible : la préférence reste valable pour la session
    }
    this.apply();
  }

  private apply(): void {
    this.doc.documentElement.setAttribute('data-theme', this.effective());
  }

  private read(): ThemePreference {
    try {
      const v = this.doc.defaultView?.localStorage.getItem(THEME_STORAGE_KEY);
      return VALID.includes(v as ThemePreference) ? (v as ThemePreference) : 'system';
    } catch {
      return 'system';
    }
  }
}
