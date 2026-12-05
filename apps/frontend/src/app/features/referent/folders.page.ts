import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { FolderSummary } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { ReferentApi } from '../../core/referent-api';
import { EmptyStateComponent, PageHeaderComponent } from '../../design-system';

/** Dossiers accessibles à la personne de confiance (la liste est filtrée côté serveur). */
@Component({
  selector: 'rl-referent-folders-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatFormFieldModule,
    MatInputModule,
    PageHeaderComponent,
    EmptyStateComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header title="Dossiers" subtitle="Les dossiers qui vous sont confiés" />
    <form (submit)="load($event)" class="row" role="search">
      <mat-form-field appearance="outline">
        <mat-label>Filtrer par nom</mat-label>
        <input matInput type="search" [formControl]="search" />
      </mat-form-field>
    </form>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (folders().length === 0 && loaded()) {
      <rl-empty-state icon="folder" title="Aucun dossier" message="Aucun dossier ne correspond." />
    } @else {
      <ul class="tree">
        @for (f of folders(); track f.id) {
          <li>
            <a [routerLink]="['/referent/dossiers', f.id]">{{ f.name }}</a>
          </li>
        }
      </ul>
    }
  `,
})
export class ReferentFoldersPage implements OnInit {
  private readonly api = inject(ReferentApi);
  protected readonly search = new FormControl('', { nonNullable: true });
  protected readonly folders = signal<FolderSummary[]>([]);
  protected readonly loaded = signal(false);
  protected readonly error = signal('');

  ngOnInit(): Promise<void> {
    return this.fetch();
  }
  protected load(e: Event): Promise<void> {
    e.preventDefault();
    return this.fetch();
  }
  private async fetch(): Promise<void> {
    this.error.set('');
    try {
      this.folders.set(await this.api.folders(this.search.value.trim() || undefined));
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.loaded.set(true);
    }
  }
}
