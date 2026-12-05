import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { SearchResults } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { ReferentApi } from '../../core/referent-api';
import { PageHeaderComponent } from '../../design-system';

/** Recherche limitée aux dossiers autorisés (filtrée côté serveur, 2 caractères minimum). */
@Component({
  selector: 'rl-referent-search-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    PageHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header
      title="Recherche"
      subtitle="Dossiers, procédures, documents, contacts et démarches"
    />
    <form (submit)="run($event)" class="row" role="search">
      <mat-form-field appearance="outline">
        <mat-label>Rechercher</mat-label>
        <input matInput type="search" [formControl]="q" />
      </mat-form-field>
      <button mat-flat-button type="submit" [disabled]="q.value.trim().length < 2">
        Rechercher
      </button>
    </form>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (results(); as r) {
      @if (total(r) === 0) {
        <p role="status">Aucun résultat.</p>
      }
      @for (g of groups; track g.key) {
        @if (r[g.key].length) {
          <h2>{{ g.label }}</h2>
          <ul>
            @for (x of r[g.key]; track x.id) {
              <li>
                <a [routerLink]="link(g.key, x)">{{ title(x) }}</a>
              </li>
            }
          </ul>
        }
      }
    }
  `,
})
export class ReferentSearchPage {
  private readonly api = inject(ReferentApi);
  protected readonly q = new FormControl('', { nonNullable: true });
  protected readonly results = signal<SearchResults | null>(null);
  protected readonly error = signal('');
  protected readonly groups: { key: keyof SearchResults; label: string }[] = [
    { key: 'folders', label: 'Dossiers' },
    { key: 'procedures', label: 'Procédures' },
    { key: 'documents', label: 'Documents' },
    { key: 'contacts', label: 'Contacts' },
    { key: 'tasks', label: 'Démarches' },
  ];
  protected readonly total = (r: SearchResults) =>
    r.folders.length +
    r.procedures.length +
    r.documents.length +
    r.contacts.length +
    r.tasks.length;
  protected readonly title = (x: { name?: string; title?: string }) => x.name ?? x.title ?? '';
  protected link(key: keyof SearchResults, x: { id: string; folderId?: string }): string[] {
    return key === 'folders' ? ['/referent/dossiers', x.id] : ['/referent/dossiers', x.folderId!];
  }

  protected async run(e: Event): Promise<void> {
    e.preventDefault();
    this.error.set('');
    try {
      this.results.set(await this.api.search(this.q.value.trim()));
    } catch (err) {
      this.error.set(toProblem(err).message);
    }
  }
}
