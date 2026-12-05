import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type { FolderDetail, FolderSummary, MovePreview } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { CalloutComponent } from '../../design-system';

export interface MoveData {
  folder: FolderDetail;
  folders: FolderSummary[];
}

/** Déplacement : aperçu exact des gains et pertes de droits avant validation (docs/08). */
@Component({
  selector: 'rl-move-dialog',
  imports: [MatDialogModule, MatButtonModule, CalloutComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './folders.scss',
  template: `
    <h2 mat-dialog-title>Déplacer « {{ data.folder.name }} »</h2>
    <mat-dialog-content>
      <div class="field">
        <label for="move-target">Nouvel emplacement</label>
        <select id="move-target" (change)="choose($event)">
          <option value="" [selected]="target() === undefined" disabled>Choisir…</option>
          @if (data.folder.parentId !== null) {
            <option value="__root__">Racine (aucun parent)</option>
          }
          @for (c of candidates(); track c.id) {
            <option [value]="c.id" [selected]="target() === c.id">{{ c.label }}</option>
          }
        </select>
      </div>
      @if (preview(); as p) {
        <p>
          {{ p.movedFolders }} dossier(s) déplacé(s), {{ p.documents }} document(s) concerné(s).
        </p>
        @if (p.changes.length === 0 && p.removedGrants.length === 0) {
          <rl-callout kind="info" title="Aucun changement de droits. ">
            Les personnes de confiance gardent exactement les mêmes accès.
          </rl-callout>
        }
        @if (p.changes.length > 0) {
          <h3>Accès modifiés</h3>
          <ul>
            @for (c of p.changes; track c.trustedUserId) {
              <li>{{ c.displayName }} : {{ c.after ? 'gagne l’accès' : 'perd l’accès' }}</li>
            }
          </ul>
        }
        @if (p.removedGrants.length > 0) {
          <rl-callout kind="warning" title="Droits de la racine supprimés. ">
            Ce dossier cesse d’être une racine : ses droits propres sont supprimés ({{
              removedNames()
            }}).
          </rl-callout>
        }
        @if (p.requiresConfirmation) {
          <label class="choice">
            <input type="checkbox" [checked]="confirmed()" (change)="confirmed.set(!confirmed())" />
            <span>Je confirme ces pertes de droits.</span>
          </label>
        }
      }
      @if (error()) {
        <p class="rl-error" role="alert">{{ error() }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Annuler</button>
      <button mat-flat-button type="button" [disabled]="!canSubmit()" (click)="submit()">
        Déplacer
      </button>
    </mat-dialog-actions>
  `,
})
export class MoveDialog {
  protected readonly data = inject<MoveData>(MAT_DIALOG_DATA);
  private readonly api = inject(FoldersApi);
  private readonly dialogs = inject(Dialogs);
  private readonly ref = inject(MatDialogRef<MoveDialog, boolean>);
  protected readonly target = signal<string | null | undefined>(undefined);
  protected readonly preview = signal<MovePreview | null>(null);
  protected readonly confirmed = signal(false);
  protected readonly error = signal('');
  protected readonly busy = signal(false);

  /** Destinations possibles : tout sauf le dossier lui-même et ses descendants (le serveur revérifie). */
  protected readonly candidates = computed(() => {
    const { folder, folders } = this.data;
    const byParent = new Map<string | null, FolderSummary[]>();
    for (const f of folders) byParent.set(f.parentId, [...(byParent.get(f.parentId) ?? []), f]);
    const label = (f: FolderSummary): string => {
      const path: string[] = [f.name];
      let p = folders.find((x) => x.id === f.parentId);
      while (p) {
        path.unshift(p.name);
        const parent: string | null = p.parentId;
        p = folders.find((x) => x.id === parent);
      }
      return path.join(' › ');
    };
    const excluded = new Set<string>([folder.id]);
    const queue = [folder.id];
    while (queue.length > 0) {
      for (const child of byParent.get(queue.shift()!) ?? []) {
        excluded.add(child.id);
        queue.push(child.id);
      }
    }
    return folders
      .filter((f) => !excluded.has(f.id) && f.id !== folder.parentId)
      .map((f) => ({ id: f.id, label: label(f) }));
  });

  protected removedNames(): string {
    return (this.preview()?.removedGrants ?? []).map((g) => g.displayName).join(', ');
  }

  protected canSubmit(): boolean {
    const p = this.preview();
    return !!p && !this.busy() && (!p.requiresConfirmation || this.confirmed());
  }

  protected async choose(event: Event): Promise<void> {
    const raw = (event.target as HTMLSelectElement).value;
    const parentId = raw === '__root__' ? null : raw;
    this.target.set(parentId);
    this.confirmed.set(false);
    this.error.set('');
    try {
      this.preview.set(await this.api.movePreview(this.data.folder.id, parentId));
    } catch (e) {
      this.preview.set(null);
      this.error.set(toProblem(e).message);
    }
  }

  protected async submit(): Promise<void> {
    const parentId = this.target();
    if (parentId === undefined) return;
    this.busy.set(true);
    try {
      const body = { parentId, ...(this.confirmed() ? { confirmLosses: true } : {}) };
      const done = await this.dialogs.withReauth(() =>
        this.api.moveFolder(this.data.folder.id, body),
      );
      if (done) this.ref.close(true);
      else this.busy.set(false);
    } catch (e) {
      this.error.set(toProblem(e).message);
      this.busy.set(false);
    }
  }
}
