import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import type { DocumentSummary } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { FoldersApi } from '../../core/folders-api';
import { MarkdownComponent } from '../../design-system/markdown';

/** Aperçu intégré des seuls types sûrs ; le serveur applique une CSP stricte et refuse les autres types. */
@Component({
  selector: 'rl-document-preview-dialog',
  imports: [MatDialogModule, MatButtonModule, MarkdownComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    img,
    video,
    iframe {
      max-width: 100%;
      width: 100%;
      border: 0;
    }
    iframe {
      height: 70vh;
    }
    pre {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      font-family: var(--rl-font-mono);
    }
  `,
  template: `
    <h2 mat-dialog-title>{{ data.name }}</h2>
    <mat-dialog-content>
      @if (error()) {
        <p class="rl-error" role="alert">{{ error() }}</p>
      }
      @switch (kind()) {
        @case ('image') {
          <img [src]="url" [alt]="'Aperçu de ' + data.name" />
        }
        @case ('pdf') {
          <iframe [src]="frameUrl" [title]="'Aperçu de ' + data.name"></iframe>
        }
        @case ('audio') {
          <audio controls [src]="url" [attr.aria-label]="data.name"></audio>
        }
        @case ('video') {
          <video controls [src]="url" [attr.aria-label]="data.name"></video>
        }
        @case ('markdown') {
          <rl-markdown [source]="text()" />
        }
        @case ('text') {
          <pre>{{ text() }}</pre>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <a mat-button [href]="download" [attr.download]="data.name">Télécharger</a>
      <button mat-button type="button" mat-dialog-close cdkFocusInitial>Fermer</button>
    </mat-dialog-actions>
  `,
})
export class DocumentPreviewDialog implements OnInit {
  protected readonly data = inject<DocumentSummary>(MAT_DIALOG_DATA);
  private readonly api = inject(FoldersApi);
  protected readonly text = signal('');
  protected readonly error = signal('');
  protected readonly url = this.api.contentUrl(this.data.id, true);
  protected readonly download = this.api.contentUrl(this.data.id, false);
  /** URL construite uniquement depuis l'identifiant interne du document, sur notre propre API. */
  protected readonly frameUrl: SafeResourceUrl = inject(
    DomSanitizer,
  ).bypassSecurityTrustResourceUrl(this.url);

  protected kind(): 'image' | 'pdf' | 'audio' | 'video' | 'markdown' | 'text' {
    const m = this.data.mimeType;
    if (m === 'application/pdf') return 'pdf';
    if (m === 'text/markdown') return 'markdown';
    if (m.startsWith('image/')) return 'image';
    if (m.startsWith('audio/')) return 'audio';
    if (m.startsWith('video/')) return 'video';
    return 'text';
  }

  async ngOnInit(): Promise<void> {
    if (this.kind() !== 'text' && this.kind() !== 'markdown') return;
    try {
      this.text.set(await this.api.documentText(this.data.id));
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
