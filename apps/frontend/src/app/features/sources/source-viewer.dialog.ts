import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import type { RemoteEntry } from '@relais/contracts';
import type { SourceBrowserApi } from '../../core/agents-api';
import { IconComponent } from '../../design-system';

export interface ViewerData {
  api: SourceBrowserApi;
  sourceId: string;
  /** Fichiers consultables du dossier courant (la navigation reste dans ce dossier). */
  items: { entry: RemoteEntry; path: string }[];
  index: number;
}

type Kind = 'image' | 'audio' | 'video' | 'frame';

/** Visionneuse plein écran : précédent/suivant, flèches du clavier, Échap pour fermer ; le serveur impose la CSP. */
@Component({
  selector: 'rl-source-viewer-dialog',
  imports: [MatDialogModule, MatButtonModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown)': 'onKey($event)' },
  styles: `
    :host {
      display: block;
    }
    .stage {
      display: grid;
      place-items: center;
      min-height: 60vh;
    }
    img,
    video {
      max-width: 100%;
      max-height: 75vh;
      object-fit: contain;
    }
    iframe {
      width: 100%;
      height: 75vh;
      border: 0;
    }
    .nav {
      display: flex;
      gap: var(--rl-space-2);
      align-items: center;
    }
  `,
  template: `
    <h2 mat-dialog-title>{{ current().entry.name }}</h2>
    <mat-dialog-content>
      <div class="stage">
        @switch (kind()) {
          @case ('image') {
            <img [src]="inlineUrl()" [alt]="current().entry.name" />
          }
          @case ('audio') {
            <audio controls [src]="inlineUrl()" [attr.aria-label]="current().entry.name"></audio>
          }
          @case ('video') {
            <video controls [src]="inlineUrl()" [attr.aria-label]="current().entry.name"></video>
          }
          @default {
            <iframe [src]="frameUrl()" [title]="'Aperçu de ' + current().entry.name"></iframe>
          }
        }
      </div>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <span class="nav" role="status">{{ position() }}</span>
      <button mat-button type="button" (click)="move(-1)" [disabled]="index() === 0">
        Précédent
      </button>
      <button
        mat-button
        type="button"
        (click)="move(1)"
        [disabled]="index() === data.items.length - 1"
      >
        Suivant
      </button>
      <a mat-button [href]="downloadUrl()" [attr.download]="current().entry.name">
        <rl-icon name="download" /> Télécharger
      </a>
      <button mat-button type="button" (click)="fullscreen()">Plein écran</button>
      <button mat-button type="button" mat-dialog-close cdkFocusInitial>Fermer</button>
    </mat-dialog-actions>
  `,
})
export class SourceViewerDialog {
  protected readonly data = inject<ViewerData>(MAT_DIALOG_DATA);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly index = signal(this.data.index);
  protected readonly current = computed(() => this.data.items[this.index()]!);
  protected readonly position = computed(() => `${this.index() + 1} sur ${this.data.items.length}`);
  protected readonly kind = computed<Kind>(() => {
    const m = this.current().entry.mimeType;
    if (m.startsWith('image/')) return 'image';
    if (m.startsWith('audio/')) return 'audio';
    if (m.startsWith('video/')) return 'video';
    return 'frame';
  });
  protected readonly inlineUrl = computed(() =>
    this.data.api.contentUrl(this.data.sourceId, this.current().path, true),
  );
  /** URL construite depuis l'API de la console uniquement (identifiants internes), jamais depuis une saisie. */
  protected readonly frameUrl = computed<SafeResourceUrl>(() =>
    this.sanitizer.bypassSecurityTrustResourceUrl(this.inlineUrl()),
  );
  protected readonly downloadUrl = computed(() =>
    this.data.api.contentUrl(this.data.sourceId, this.current().path, false),
  );

  protected move(delta: number): void {
    const next = this.index() + delta;
    if (next >= 0 && next < this.data.items.length) this.index.set(next);
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowLeft') this.move(-1);
    else if (event.key === 'ArrowRight') this.move(1);
  }

  protected fullscreen(): void {
    void this.host.nativeElement.querySelector('.stage')?.requestFullscreen?.();
  }
}
