import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import {
  FOLDER_PRIORITIES,
  type FolderDetail,
  type FolderPriority,
  type FolderSummary,
  type TemplateSpec,
} from '@relais/contracts';
import { firstValueFrom } from 'rxjs';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import {
  CalloutComponent,
  IconComponent,
  PageHeaderComponent,
  type Crumb,
} from '../../design-system';
import { MarkdownComponent } from '../../design-system/markdown';
import { ContactsSection } from './contacts-section';
import { DocumentsSection } from './documents-section';
import { GrantsSection } from './grants-section';
import { MoveDialog, type MoveData } from './move.dialog';
import { NewFolderDialog, type NewFolderData } from './new-folder.dialog';
import { SourcesSection } from '../sources/sources-section';
import { ArchivesSection } from '../recipes/archives-section';
import { RecipesSection } from '../recipes/recipes-section';
import { ProceduresSection } from './procedures-section';
import { TemplateFieldsComponent } from './template-fields';

export const PRIORITY_LABELS: Record<FolderPriority, string> = {
  low: 'Basse',
  normal: 'Normale',
  high: 'Haute',
  critical: 'Critique',
};

/** Fiche d'un dossier : informations, procédures, contacts, documents et droits (racine). */
@Component({
  selector: 'rl-folder-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CalloutComponent,
    ContactsSection,
    DocumentsSection,
    GrantsSection,
    IconComponent,
    MarkdownComponent,
    PageHeaderComponent,
    ProceduresSection,
    SourcesSection,
    RecipesSection,
    ArchivesSection,
    TemplateFieldsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './folders.scss',
  template: `
    @if (folder(); as f) {
      <rl-page-header [title]="f.name" [subtitle]="templateLabel()" [crumbs]="crumbs()">
        <button mat-stroked-button type="button" (click)="addChild()">
          <rl-icon name="plus" /> Sous-dossier
        </button>
        <button mat-stroked-button type="button" (click)="move()">Déplacer</button>
        <button mat-stroked-button type="button" (click)="remove()">
          <rl-icon name="trash" /> Supprimer
        </button>
      </rl-page-header>

      <div aria-live="polite">
        @if (message()) {
          <rl-callout kind="success" title="Fait. ">{{ message() }}</rl-callout>
        }
      </div>
      @if (error()) {
        <p class="rl-error" role="alert">{{ error() }}</p>
      }

      @if (children().length > 0) {
        <h2>Sous-dossiers</h2>
        <ul class="tree">
          @for (c of children(); track c.id) {
            <li>
              <a [routerLink]="['/dossiers', c.id]">{{ c.name }}</a>
            </li>
          }
        </ul>
      }

      <h2 id="informations">Informations</h2>
      <form [formGroup]="form" (submit)="save($event)" aria-label="Informations du dossier">
        <mat-form-field appearance="outline">
          <mat-label>Nom</mat-label>
          <input matInput formControlName="name" maxlength="200" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Description</mat-label>
          <input matInput formControlName="description" maxlength="2000" />
        </mat-form-field>
        <div class="row">
          <div class="field">
            <label for="priority">Priorité</label>
            <select id="priority" formControlName="priority">
              @for (p of priorities; track p) {
                <option [value]="p">{{ priorityLabel(p) }}</option>
              }
            </select>
          </div>
          <mat-form-field appearance="outline">
            <mat-label>Dernière vérification</mat-label>
            <input matInput type="date" formControlName="lastVerified" />
          </mat-form-field>
        </div>
        <mat-form-field appearance="outline">
          <mat-label>Références Bitwarden (séparées par des virgules)</mat-label>
          <input matInput formControlName="bitwarden" />
          <mat-hint>Uniquement des références, jamais de mot de passe.</mat-hint>
        </mat-form-field>

        @if (spec(); as s) {
          @if (s.fields.length > 0) {
            <h3>{{ s.label }}</h3>
            <rl-template-fields [fields]="s.fields" [(value)]="config" />
          }
        }

        <div class="field">
          <label for="instructions">Instructions (Markdown)</label>
          <textarea id="instructions" rows="10" formControlName="instructions"></textarea>
        </div>
        <div class="actions">
          <button mat-stroked-button type="button" (click)="previewing.set(!previewing())">
            {{ previewing() ? 'Masquer l’aperçu' : 'Aperçu des instructions' }}
          </button>
        </div>
        @if (previewing()) {
          <rl-markdown [source]="form.controls.instructions.value" />
        }
        <div class="actions">
          <button mat-flat-button type="submit" [disabled]="busy()">Enregistrer</button>
        </div>
      </form>

      <rl-procedures-section [folderId]="f.id" />
      <rl-contacts-section [folderId]="f.id" />
      <p>
        <a mat-stroked-button [routerLink]="['/dossiers', f.id, 'demarches']"
          >Démarches préparées</a
        >
      </p>
      <rl-documents-section [folderId]="f.id" />
      <rl-sources-section [folderId]="f.id" />
      <rl-recipes-section [folderId]="f.id" (jobsSettled)="archivesTick.update((n) => n + 1)" />
      <rl-archives-section [folderId]="f.id" [refreshTick]="archivesTick()" />
      <rl-grants-section
        [folderId]="f.id"
        [isRoot]="f.rootId === f.id"
        [rootName]="f.path[0]?.name ?? ''"
      />
    } @else if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
      <a mat-button routerLink="/dossiers">Retour aux dossiers</a>
    }
  `,
})
export class FolderPage {
  /** Identifiant issu de la route (liaison d'entrée du routeur). */
  readonly id = input.required<string>();
  private readonly api = inject(FoldersApi);
  private readonly dialog = inject(MatDialog);
  private readonly dialogs = inject(Dialogs);
  private readonly router = inject(Router);

  protected readonly archivesTick = signal(0);
  protected readonly folder = signal<FolderDetail | null>(null);
  protected readonly children = signal<FolderSummary[]>([]);
  protected readonly templates = signal<TemplateSpec[]>([]);
  protected readonly error = signal('');
  protected readonly message = signal('');
  protected readonly busy = signal(false);
  protected readonly previewing = signal(false);
  protected readonly priorities = FOLDER_PRIORITIES;
  /** Valeurs des champs spécifiques au template, éditées par `rl-template-fields`. */
  protected config: Record<string, unknown> = {};
  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    description: new FormControl('', { nonNullable: true }),
    priority: new FormControl<FolderPriority>('normal', { nonNullable: true }),
    lastVerified: new FormControl('', { nonNullable: true }),
    bitwarden: new FormControl('', { nonNullable: true }),
    instructions: new FormControl('', { nonNullable: true }),
  });

  constructor() {
    effect(() => {
      void this.load(this.id());
    });
  }

  protected priorityLabel = (p: FolderPriority) => PRIORITY_LABELS[p];

  protected spec(): TemplateSpec | undefined {
    const f = this.folder();
    return f ? this.templates().find((t) => t.id === f.template) : undefined;
  }

  protected templateLabel(): string {
    return this.spec()?.label ?? '';
  }

  protected crumbs(): Crumb[] {
    const f = this.folder();
    return [
      { label: 'Dossiers', link: '/dossiers' },
      ...(f?.path.slice(0, -1).map((p) => ({ label: p.name, link: `/dossiers/${p.id}` })) ?? []),
      ...(f ? [{ label: f.name }] : []),
    ];
  }

  private async load(id: string): Promise<void> {
    try {
      const [folder, all, templates] = await Promise.all([
        this.api.folder(id),
        this.api.folders(),
        this.api.templates(),
      ]);
      this.templates.set(templates);
      this.children.set(all.filter((f) => f.parentId === id));
      this.apply(folder);
      this.error.set('');
    } catch (e) {
      this.folder.set(null);
      this.error.set(toProblem(e).message);
    }
  }

  private apply(f: FolderDetail): void {
    this.folder.set(f);
    this.config = { ...f.config };
    this.form.reset({
      name: f.name,
      description: f.description,
      priority: f.priority,
      lastVerified: f.lastVerifiedAt?.slice(0, 10) ?? '',
      bitwarden: f.bitwardenRefs.join(', '),
      instructions: f.instructions,
    });
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    const f = this.folder();
    if (!f) return;
    if (this.form.invalid) {
      this.error.set('Le nom du dossier est obligatoire.');
      return;
    }
    const v = this.form.getRawValue();
    this.busy.set(true);
    try {
      this.apply(
        await this.api.updateFolder(f.id, {
          version: f.version,
          name: v.name.trim(),
          description: v.description,
          priority: v.priority,
          instructions: v.instructions,
          lastVerifiedAt: v.lastVerified ? `${v.lastVerified}T00:00:00.000Z` : null,
          bitwardenRefs: v.bitwarden
            .split(',')
            .map((r) => r.trim())
            .filter((r) => r.length > 0),
          config: this.config,
        }),
      );
      this.error.set('');
      this.message.set('Dossier enregistré.');
    } catch (e) {
      this.message.set('');
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async addChild(): Promise<void> {
    const f = this.folder();
    if (!f) return;
    const ref = this.dialog.open<NewFolderDialog, NewFolderData, FolderDetail>(NewFolderDialog, {
      data: { parentId: f.id, parentName: f.name },
    });
    const created = await firstValueFrom(ref.afterClosed());
    if (created) await this.router.navigate(['/dossiers', created.id]);
  }

  protected async move(): Promise<void> {
    const f = this.folder();
    if (!f) return;
    try {
      const folders = await this.api.folders();
      const ref = this.dialog.open<MoveDialog, MoveData, boolean>(MoveDialog, {
        data: { folder: f, folders },
        width: '36rem',
        maxWidth: '95vw',
      });
      if (await firstValueFrom(ref.afterClosed())) await this.load(f.id);
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected async remove(): Promise<void> {
    const f = this.folder();
    if (!f) return;
    const ok = await this.dialogs.confirm({
      title: 'Supprimer le dossier',
      message: `« ${f.name} », ses documents, procédures et associations seront définitivement supprimés.`,
      confirmLabel: 'Supprimer',
    });
    if (!ok) return;
    try {
      // withReauth renvoie undefined si la réauthentification est annulée : rien n'a alors été supprimé.
      const done = await this.dialogs.withReauth(async () => {
        await this.api.deleteFolder(f.id);
        return true;
      });
      if (!done) return;
      await this.router.navigate(f.parentId ? ['/dossiers', f.parentId] : ['/dossiers']);
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
