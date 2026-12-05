import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import type { FileSourceView, RemoteEntry, RemoteListing } from '@relais/contracts';
import { toProblem } from '../../core/api';
import type { SourceBrowserApi } from '../../core/agents-api';
import { formatSize } from '../folders/documents-section';
import { IconComponent } from '../../design-system';
import { SourceViewerDialog, type ViewerData } from './source-viewer.dialog';

const DATE = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

export const joinPath = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);

/** Navigateur de fichiers en lecture seule (liste ou galerie) : identique pour l'administrateur et le référent. */
@Component({
  selector: 'rl-source-browser',
  imports: [MatButtonModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
    }
    .crumbs {
      display: flex;
      flex-wrap: wrap;
      gap: var(--rl-space-1);
      align-items: center;
      margin: var(--rl-space-2) 0;
    }
    .gallery {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: var(--rl-space-3);
      grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
    }
    .tile {
      display: grid;
      gap: var(--rl-space-1);
      width: 100%;
      padding: var(--rl-space-2);
      background: var(--rl-surface);
      color: var(--rl-text);
      border: 1px solid var(--rl-border);
      border-radius: var(--rl-radius);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .tile:hover {
      background: var(--rl-hover);
    }
    .tile:focus-visible {
      outline: 2px solid var(--rl-focus);
      outline-offset: 2px;
    }
    .tile img,
    .tile .ph {
      width: 100%;
      aspect-ratio: 1;
      object-fit: cover;
      border-radius: var(--rl-radius);
      background: var(--rl-hover);
      display: grid;
      place-items: center;
    }
    .name {
      overflow-wrap: anywhere;
      font-size: var(--rl-text-small);
    }
    .link {
      background: none;
      border: 0;
      padding: 0;
      font: inherit;
      color: var(--rl-primary);
      cursor: pointer;
      text-decoration: underline;
    }
    .link:focus-visible {
      outline: 2px solid var(--rl-focus);
      outline-offset: 2px;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `,
  template: `
    <div class="rl-toolbar">
      <nav class="crumbs" [attr.aria-label]="'Chemin dans ' + source().name">
        <button type="button" class="link" (click)="go('')">{{ source().name }}</button>
        @for (c of crumbs(); track c.path) {
          <span aria-hidden="true">/</span>
          <button type="button" class="link" (click)="go(c.path)">{{ c.label }}</button>
        }
      </nav>
      <button
        mat-stroked-button
        type="button"
        [attr.aria-pressed]="mode() === 'gallery'"
        (click)="toggle()"
      >
        {{ mode() === 'gallery' ? 'Afficher la liste' : 'Afficher la galerie' }}
      </button>
    </div>

    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
      <button mat-stroked-button type="button" (click)="reload()">Réessayer</button>
    } @else if (loading()) {
      <p role="status">Chargement…</p>
    } @else if (listing(); as l) {
      @if (l.truncated) {
        <p class="rl-muted">
          Ce dossier est volumineux : seuls les premiers éléments sont affichés.
        </p>
      }
      @if (l.entries.length === 0) {
        <p class="rl-muted">Ce dossier est vide.</p>
      } @else if (mode() === 'gallery') {
        <ul class="gallery" aria-label="Galerie">
          @for (e of l.entries; track e.name) {
            <li>
              <button type="button" class="tile" (click)="activate(e)">
                @if (e.thumbnail) {
                  <img [src]="thumb(e)" [alt]="e.name" loading="lazy" />
                } @else {
                  <span class="ph" aria-hidden="true"
                    ><rl-icon [name]="e.type === 'dir' ? 'folder' : 'files'" [size]="32"
                  /></span>
                }
                <span class="name"
                  >{{ e.name }}
                  @if (e.type === 'dir') {
                    <span class="sr-only"> (dossier)</span>
                  }
                </span>
              </button>
            </li>
          }
        </ul>
      } @else {
        <table class="rl-table">
          <caption class="sr-only">
            Contenu de
            {{
              source().name
            }}
          </caption>
          <thead>
            <tr>
              <th scope="col">Nom</th>
              <th scope="col">Taille</th>
              <th scope="col">Modifié le</th>
              <th scope="col"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (e of l.entries; track e.name) {
              <tr>
                <td>
                  @if (e.type === 'dir') {
                    <rl-icon name="folder" />
                    <button type="button" class="link" (click)="go(full(e))">
                      {{ e.name }}<span class="sr-only"> (dossier)</span>
                    </button>
                  } @else {
                    {{ e.name }}
                  }
                </td>
                <td>{{ e.type === 'dir' ? '' : size(e.size) }}</td>
                <td>{{ date(e.modifiedAt) }}</td>
                <td>
                  @if (e.type === 'file') {
                    @if (e.previewable) {
                      <button mat-button type="button" (click)="view(e)">
                        Aperçu<span class="sr-only"> de {{ e.name }}</span>
                      </button>
                    }
                    <a mat-button [href]="download(e)" [attr.download]="e.name">
                      Télécharger<span class="sr-only"> {{ e.name }}</span>
                    </a>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      }
    }
  `,
})
export class SourceBrowser {
  readonly source = input.required<FileSourceView>();
  readonly api = input.required<SourceBrowserApi>();
  private readonly dialog = inject(MatDialog);
  protected readonly path = signal('');
  protected readonly listing = signal<RemoteListing | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly mode = signal<'list' | 'gallery'>('list');
  protected readonly crumbs = computed(() => {
    const parts = this.path().split('/').filter(Boolean);
    return parts.map((label, i) => ({ label, path: parts.slice(0, i + 1).join('/') }));
  });
  private seq = 0;

  constructor() {
    effect(() => {
      this.source();
      this.path.set('');
    });
    effect(() => {
      void this.load(this.source().id, this.path());
    });
  }

  protected size = formatSize;
  protected date = (iso: string) => DATE.format(new Date(iso));
  protected full = (e: RemoteEntry) => joinPath(this.path(), e.name);
  protected thumb = (e: RemoteEntry) => this.api().thumbUrl(this.source().id, this.full(e));
  protected download = (e: RemoteEntry) =>
    this.api().contentUrl(this.source().id, this.full(e), false);

  private async load(id: string, path: string): Promise<void> {
    const n = ++this.seq;
    this.loading.set(true);
    this.error.set('');
    try {
      const l = await this.api().listing(id, path);
      if (n === this.seq) this.listing.set(l);
    } catch (e) {
      if (n === this.seq) {
        this.listing.set(null);
        this.error.set(toProblem(e).message);
      }
    } finally {
      if (n === this.seq) this.loading.set(false);
    }
  }

  protected go(path: string): void {
    this.path.set(path);
  }

  protected reload(): void {
    void this.load(this.source().id, this.path());
  }

  protected toggle(): void {
    this.mode.set(this.mode() === 'list' ? 'gallery' : 'list');
  }

  protected activate(e: RemoteEntry): void {
    if (e.type === 'dir') this.go(this.full(e));
    else if (e.previewable) this.view(e);
  }

  protected view(e: RemoteEntry): void {
    const items = (this.listing()?.entries ?? [])
      .filter((x) => x.type === 'file' && x.previewable)
      .map((x) => ({ entry: x, path: this.full(x) }));
    const index = items.findIndex((x) => x.entry.name === e.name);
    if (index < 0) return;
    this.dialog.open<SourceViewerDialog, ViewerData>(SourceViewerDialog, {
      data: { api: this.api(), sourceId: this.source().id, items, index },
      width: '96vw',
      maxWidth: '96vw',
    });
  }
}
