import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { PROCEDURE_KINDS, type ProcedureKind, type ProcedureSummary } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { IconComponent } from '../../design-system';

export const PROCEDURE_LABELS: Record<ProcedureKind, string> = {
  install: 'Installation',
  restore: 'Restauration',
  admin: 'Administration',
  maintenance: 'Maintenance',
  troubleshoot: 'Dépannage',
  migration: 'Migration',
  shutdown: 'Arrêt',
};

import { MarkdownComponent } from '../../design-system/markdown';

const DATE = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium' });

/** Procédures Markdown libres d'un dossier (installation, restauration, dépannage…). */
@Component({
  selector: 'rl-procedures-section',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    IconComponent,
    MarkdownComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './folders.scss',
  template: `
    <h2 id="procedures">Procédures</h2>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @for (p of procedures(); track p.id) {
      <details>
        <summary>
          {{ label(p.kind) }} — {{ p.title }}
          <span class="rl-muted">
            · vérifiée : {{ p.lastVerifiedAt ? date(p.lastVerifiedAt) : 'jamais' }}
          </span>
        </summary>
        <rl-markdown [source]="p.body" />
        <div class="actions">
          <button mat-button type="button" (click)="edit(p)">
            Modifier<span class="sr-only"> la procédure {{ p.title }}</span>
          </button>
          <button mat-button type="button" (click)="verified(p)">
            Marquer comme vérifiée<span class="sr-only"> : {{ p.title }}</span>
          </button>
          <button mat-button type="button" (click)="remove(p)">
            Supprimer<span class="sr-only"> la procédure {{ p.title }}</span>
          </button>
        </div>
      </details>
    } @empty {
      <p class="rl-muted">Aucune procédure pour ce dossier.</p>
    }

    @if (editing() === null) {
      <button mat-stroked-button type="button" (click)="startNew()">
        <rl-icon name="plus" /> Ajouter une procédure
      </button>
    } @else {
      <form [formGroup]="form" (submit)="save($event)" aria-label="Procédure">
        <div class="field">
          <label for="proc-kind">Type</label>
          <select id="proc-kind" formControlName="kind">
            @for (k of kinds; track k) {
              <option [value]="k">{{ label(k) }}</option>
            }
          </select>
        </div>
        <mat-form-field appearance="outline">
          <mat-label>Titre</mat-label>
          <input matInput formControlName="title" maxlength="200" />
        </mat-form-field>
        <div class="field">
          <label for="proc-body">Contenu (Markdown)</label>
          <textarea id="proc-body" rows="10" formControlName="body"></textarea>
        </div>
        <div class="actions">
          <button mat-flat-button type="submit" [disabled]="busy()">
            Enregistrer la procédure
          </button>
          <button mat-button type="button" (click)="editing.set(null)">Annuler</button>
        </div>
      </form>
    }
  `,
})
export class ProceduresSection {
  readonly folderId = input.required<string>();
  private readonly api = inject(FoldersApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly kinds = PROCEDURE_KINDS;
  protected readonly procedures = signal<ProcedureSummary[]>([]);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  /** null : pas de formulaire ; '' : création ; sinon identifiant de la procédure modifiée. */
  protected readonly editing = signal<string | null>(null);
  protected readonly form = new FormGroup({
    kind: new FormControl<ProcedureKind>('install', { nonNullable: true }),
    title: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    body: new FormControl('', { nonNullable: true }),
  });

  constructor() {
    effect(() => {
      void this.load(this.folderId());
    });
  }

  protected label = (k: ProcedureKind) => PROCEDURE_LABELS[k];
  protected date = (iso: string) => DATE.format(new Date(iso));

  private async load(folderId: string): Promise<void> {
    try {
      this.procedures.set(await this.api.procedures(folderId));
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected startNew(): void {
    this.form.reset({ kind: 'install', title: '', body: '' });
    this.editing.set('');
  }

  protected edit(p: ProcedureSummary): void {
    this.form.reset({ kind: p.kind, title: p.title, body: p.body });
    this.editing.set(p.id);
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    if (this.form.invalid) {
      this.error.set('Le titre de la procédure est obligatoire.');
      return;
    }
    const v = this.form.getRawValue();
    this.busy.set(true);
    try {
      const id = this.editing();
      await (id ? this.api.updateProcedure(id, v) : this.api.createProcedure(this.folderId(), v));
      this.editing.set(null);
      this.error.set('');
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async verified(p: ProcedureSummary): Promise<void> {
    await this.run(() =>
      this.api.updateProcedure(p.id, { lastVerifiedAt: new Date().toISOString() }),
    );
  }

  protected async remove(p: ProcedureSummary): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Supprimer la procédure',
      message: `« ${p.title} » sera définitivement supprimée.`,
      confirmLabel: 'Supprimer',
    });
    if (ok) await this.run(() => this.api.deleteProcedure(p.id));
  }

  private async run(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
      this.error.set('');
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
