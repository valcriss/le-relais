import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { DocumentSummary } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { IconComponent } from '../../design-system';
import { DocumentPreviewDialog } from './document-preview.dialog';

const DATE = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short' });

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`;
}

/** Documents internes d'un dossier : dépôt, aperçu, téléchargement, renommage, suppression (admin). */
@Component({
  selector: 'rl-documents-section',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './folders.scss',
  template: `
    <h2 id="documents">Documents</h2>
    <p class="rl-muted">
      Fichiers conservés chiffrés par Le Relais. Les personnes de confiance peuvent les consulter et
      les télécharger, jamais les modifier.
    </p>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (documents().length > 0) {
      <table class="rl-table">
        <caption class="sr-only">
          Documents de ce dossier
        </caption>
        <thead>
          <tr>
            <th scope="col">Nom</th>
            <th scope="col">Taille</th>
            <th scope="col">Ajouté le</th>
            <th scope="col"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          @for (d of documents(); track d.id) {
            <tr>
              <td>
                @if (renaming() === d.id) {
                  <form class="row" (submit)="rename($event, d)">
                    <mat-form-field appearance="outline">
                      <mat-label>Nouveau nom</mat-label>
                      <input matInput [formControl]="newName" maxlength="200" />
                    </mat-form-field>
                    <button mat-flat-button type="submit">Renommer</button>
                    <button mat-button type="button" (click)="renaming.set(null)">Annuler</button>
                  </form>
                } @else {
                  {{ d.name }}
                }
              </td>
              <td>{{ size(d.size) }}</td>
              <td>{{ date(d.createdAt) }}</td>
              <td>
                @if (d.previewable) {
                  <button mat-button type="button" (click)="preview(d)">
                    Aperçu<span class="sr-only"> de {{ d.name }}</span>
                  </button>
                }
                <a mat-button [href]="url(d)" [attr.download]="d.name">
                  Télécharger<span class="sr-only"> {{ d.name }}</span>
                </a>
                <button mat-button type="button" (click)="startRename(d)">
                  Renommer<span class="sr-only"> {{ d.name }}</span>
                </button>
                <button mat-button type="button" (click)="remove(d)">
                  Supprimer<span class="sr-only"> {{ d.name }}</span>
                </button>
              </td>
            </tr>
          }
        </tbody>
      </table>
    } @else {
      <p class="rl-muted">Aucun document dans ce dossier.</p>
    }

    <div class="field">
      <label for="upload">Ajouter un document</label>
      <input id="upload" type="file" (change)="upload($event)" [disabled]="busy()" />
    </div>
    @if (busy()) {
      <p role="status"><rl-icon name="upload" /> Envoi et chiffrement en cours…</p>
    }
  `,
})
export class DocumentsSection {
  readonly folderId = input.required<string>();
  private readonly api = inject(FoldersApi);
  private readonly dialogs = inject(Dialogs);
  private readonly dialog = inject(MatDialog);
  protected readonly documents = signal<DocumentSummary[]>([]);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly renaming = signal<string | null>(null);
  protected readonly newName = new FormControl('', { nonNullable: true });

  constructor() {
    effect(() => {
      void this.load(this.folderId());
    });
  }

  protected size = formatSize;
  protected date = (iso: string) => DATE.format(new Date(iso));
  protected url = (d: DocumentSummary) => this.api.contentUrl(d.id, false);

  private async load(folderId: string): Promise<void> {
    try {
      this.documents.set(await this.api.documents(folderId));
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected async upload(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    this.busy.set(true);
    try {
      await this.api.uploadDocument(this.folderId(), file);
      this.error.set('');
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      input.value = '';
      this.busy.set(false);
    }
  }

  protected preview(d: DocumentSummary): void {
    this.dialog.open(DocumentPreviewDialog, { data: d, width: '48rem', maxWidth: '95vw' });
  }

  protected startRename(d: DocumentSummary): void {
    this.newName.setValue(d.name);
    this.renaming.set(d.id);
  }

  protected async rename(event: Event, d: DocumentSummary): Promise<void> {
    event.preventDefault();
    try {
      await this.api.renameDocument(d.id, this.newName.value);
      this.renaming.set(null);
      this.error.set('');
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected async remove(d: DocumentSummary): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Supprimer le document',
      message: `« ${d.name} » et son contenu chiffré seront définitivement supprimés.`,
      confirmLabel: 'Supprimer',
    });
    if (!ok) return;
    try {
      await this.api.deleteDocument(d.id);
      this.error.set('');
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
