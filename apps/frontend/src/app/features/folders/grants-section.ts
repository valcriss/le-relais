import { RouterLink } from '@angular/router';
import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { FolderSummary, TrustedUserSummary } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { CalloutComponent } from '../../design-system';

/**
 * Droits d'accès d'une RACINE : une personne de confiance voit la racine et tous ses descendants, présents
 * et futurs. Aucun droit propre à un sous-dossier. Le libellé d'une personne ne donne aucun droit.
 */
@Component({
  selector: 'rl-grants-section',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CalloutComponent,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './folders.scss',
  template: `
    <h2 id="droits">Droits d’accès</h2>
    @if (!isRoot()) {
      <rl-callout kind="info" title="Droits hérités. ">
        Ce dossier hérite des droits de sa racine « {{ rootName() }} ». Les droits ne se définissent
        que sur les dossiers racines.
      </rl-callout>
    } @else {
      <p>
        Les personnes cochées accèdent à ce dossier et à tous ses sous-dossiers, y compris ceux
        créés plus tard. Par défaut, personne n’a accès.
      </p>
      @if (error()) {
        <p class="rl-error" role="alert">{{ error() }}</p>
      }
      @if (message()) {
        <p role="status">{{ message() }}</p>
      }
      @if (people().length > 0) {
        <fieldset class="choices">
          <legend>Personnes de confiance autorisées</legend>
          @for (p of people(); track p.id) {
            <label class="choice">
              <input type="checkbox" [checked]="selected().has(p.id)" (change)="toggle(p.id)" />
              <span>
                {{ p.displayName }}
                @if (p.label) {
                  <span class="rl-muted"> — {{ p.label }}</span>
                }
              </span>
              <button mat-button type="button" (click)="showPreview(p)">
                Voir ce qu’elle voit<span class="sr-only"> : {{ p.displayName }}</span>
              </button>
              <button mat-button type="button" (click)="removePerson(p)">
                Supprimer<span class="sr-only"> {{ p.displayName }}</span>
              </button>
            </label>
          }
        </fieldset>
        <div class="actions">
          <button mat-flat-button type="button" (click)="save()">Enregistrer les droits</button>
        </div>
      } @else {
        <p class="rl-muted">Aucune personne de confiance déclarée.</p>
      }
      @if (preview(); as pv) {
        <h3>Aperçu en lecture seule : {{ pv.name }}</h3>
        @if (pv.folders.length === 0) {
          <p class="rl-muted">Cette personne ne voit aucun dossier.</p>
        } @else {
          <ul>
            @for (f of pv.folders; track f.id) {
              <li>{{ f.name }}</li>
            }
          </ul>
        }
      }
      <form (submit)="addPerson($event)" aria-label="Ajouter une personne de confiance">
        <mat-form-field appearance="outline">
          <mat-label>Nouvelle personne de confiance</mat-label>
          <input matInput [formControl]="newPerson" maxlength="200" />
        </mat-form-field>
        <div class="actions">
          <button mat-stroked-button type="submit">Ajouter la personne</button>
        </div>
      </form>
      <p class="rl-muted">
        Les adresses, liens d’accès et sessions des personnes de confiance se gèrent dans
        <a routerLink="/personnes">Personnes de confiance</a>.
      </p>
    }
  `,
})
export class GrantsSection {
  readonly folderId = input.required<string>();
  readonly isRoot = input.required<boolean>();
  readonly rootName = input('');
  private readonly api = inject(FoldersApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly people = signal<TrustedUserSummary[]>([]);
  protected readonly selected = signal<ReadonlySet<string>>(new Set());
  protected readonly preview = signal<{ name: string; folders: FolderSummary[] } | null>(null);
  protected readonly error = signal('');
  protected readonly message = signal('');
  protected readonly newPerson = new FormControl('', { nonNullable: true });

  constructor() {
    effect(() => {
      if (this.isRoot()) void this.load(this.folderId());
    });
  }

  private async load(rootId: string): Promise<void> {
    try {
      const [people, grants] = await Promise.all([
        this.api.trustedUsers(),
        this.api.grants(rootId),
      ]);
      this.people.set(people);
      this.selected.set(new Set(grants.trustedUserIds));
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected toggle(id: string): void {
    const next = new Set(this.selected());
    if (!next.delete(id)) next.add(id);
    this.selected.set(next);
    this.message.set('');
  }

  protected async save(): Promise<void> {
    try {
      const ids = [...this.selected()];
      const done = await this.dialogs.withReauth(() => this.api.setGrants(this.folderId(), ids));
      if (done) {
        this.error.set('');
        this.message.set('Droits enregistrés.');
      }
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected async showPreview(p: TrustedUserSummary): Promise<void> {
    try {
      this.preview.set({ name: p.displayName, folders: await this.api.previewFor(p.id) });
      this.error.set('');
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected async addPerson(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newPerson.value.trim();
    if (!name) return;
    try {
      await this.api.createTrusted(name);
      this.newPerson.setValue('');
      this.error.set('');
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected async removePerson(p: TrustedUserSummary): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Supprimer la personne de confiance',
      message: `« ${p.displayName} » perdra tous ses accès. Cette action est définitive.`,
      confirmLabel: 'Supprimer',
    });
    if (!ok) return;
    try {
      await this.dialogs.withReauth(() => this.api.deleteTrusted(p.id));
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
