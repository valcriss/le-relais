import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { FolderDetail, FolderSummary } from '@relais/contracts';
import { firstValueFrom } from 'rxjs';
import { toProblem } from '../../core/api';
import { FoldersApi } from '../../core/folders-api';
import {
  EmptyStateComponent,
  IconComponent,
  PageHeaderComponent,
  isIconName,
  type IconName,
} from '../../design-system';
import { NewFolderDialog, type NewFolderData } from './new-folder.dialog';

interface Row {
  folder: FolderSummary;
  depth: number;
}

/** Arborescence des dossiers : parcours, recherche et création (administrateur). */
@Component({
  selector: 'rl-folders-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    EmptyStateComponent,
    IconComponent,
    PageHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './folders.scss',
  template: `
    <rl-page-header title="Dossiers" subtitle="Arborescence du plan de continuité">
      <button mat-flat-button type="button" (click)="create()">
        <rl-icon name="plus" /> Nouveau dossier
      </button>
    </rl-page-header>

    <form class="rl-toolbar" role="search" (submit)="search($event)">
      <mat-form-field appearance="outline">
        <mat-label>Rechercher un dossier</mat-label>
        <input matInput type="search" [formControl]="query" maxlength="100" />
      </mat-form-field>
      <button mat-stroked-button type="submit">Rechercher</button>
      @if (searched()) {
        <button mat-button type="button" (click)="reset()">Afficher l’arborescence</button>
      }
    </form>

    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }

    @if (loaded() && rows().length === 0) {
      <rl-empty-state
        title="Aucun dossier"
        message="Créez un premier dossier racine pour commencer à organiser le plan."
      />
    } @else {
      <ul class="tree" aria-label="Dossiers">
        @for (r of rows(); track r.folder.id) {
          <li>
            <a
              [routerLink]="['/dossiers', r.folder.id]"
              [style.padding-left.rem]="0.75 + r.depth * 1.5"
            >
              <rl-icon [name]="icon(r.folder)" />
              <span>{{ r.folder.name }}</span>
              @if (r.folder.priority === 'critical' || r.folder.priority === 'high') {
                <span class="rl-muted">
                  · {{ r.folder.priority === 'critical' ? 'critique' : 'priorité haute' }}
                </span>
              }
            </a>
          </li>
        }
      </ul>
    }
  `,
})
export class FoldersPage implements OnInit {
  private readonly api = inject(FoldersApi);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  protected readonly rows = signal<Row[]>([]);
  protected readonly loaded = signal(false);
  protected readonly searched = signal(false);
  protected readonly error = signal('');
  protected readonly query = new FormControl('', { nonNullable: true });

  ngOnInit(): Promise<void> {
    return this.load('');
  }

  protected icon(f: FolderSummary): IconName {
    return isIconName(f.icon) ? f.icon : 'folder';
  }

  private async load(search: string): Promise<void> {
    try {
      const folders = await this.api.folders(search);
      this.rows.set(search ? folders.map((folder) => ({ folder, depth: 0 })) : flatten(folders));
      this.searched.set(search !== '');
      this.error.set('');
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.loaded.set(true);
    }
  }

  protected search(event: Event): Promise<void> {
    event.preventDefault();
    return this.load(this.query.value.trim());
  }

  protected reset(): Promise<void> {
    this.query.setValue('');
    return this.load('');
  }

  protected async create(): Promise<void> {
    const ref = this.dialog.open<NewFolderDialog, NewFolderData, FolderDetail>(NewFolderDialog, {
      data: { parentId: null, parentName: null },
    });
    const created = await firstValueFrom(ref.afterClosed());
    if (created) await this.router.navigate(['/dossiers', created.id]);
  }
}

/** Parcours en profondeur : chaque dossier suit son parent, les frères sont déjà triés par position. */
export function flatten(folders: FolderSummary[]): Row[] {
  const byParent = new Map<string | null, FolderSummary[]>();
  for (const f of folders) byParent.set(f.parentId, [...(byParent.get(f.parentId) ?? []), f]);
  const out: Row[] = [];
  const walk = (parent: string | null, depth: number): void => {
    for (const f of byParent.get(parent) ?? []) {
      out.push({ folder: f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
