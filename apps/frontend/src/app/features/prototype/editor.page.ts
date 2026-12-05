import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { CalloutComponent, PageHeaderComponent, StatusBadgeComponent } from '../../design-system';

@Component({
  selector: 'rl-editor-page',
  imports: [MatButtonToggleModule, PageHeaderComponent, StatusBadgeComponent, CalloutComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <rl-page-header
      title="Procédure de restauration du site"
      [crumbs]="[
        { label: 'Documents', link: '/prototype/documents' },
        { label: 'Procédure de restauration' },
      ]"
    >
      <rl-status-badge kind="info">Brouillon enregistré</rl-status-badge>
    </rl-page-header>
    <mat-button-toggle-group
      aria-label="Mode d’édition"
      [value]="mode()"
      (change)="mode.set($event.value)"
    >
      <mat-button-toggle value="visuel">Visuel</mat-button-toggle>
      <mat-button-toggle value="source">Source</mat-button-toggle>
    </mat-button-toggle-group>
    @if (mode() === 'source') {
      <label class="rl-sr-only" for="src">Source Markdown</label>
      <textarea id="src" rows="12">{{ source }}</textarea>
    } @else {
      <article class="rl-doc">
        <h2>Restaurer le site</h2>
        <ol>
          <li>Récupérer l’archive depuis la destination.</li>
          <li>Restaurer la base : <code>psql -f dump.sql</code></li>
          <li>Redémarrer le conteneur du site.</li>
        </ol>
        <rl-callout kind="warning" title="Attention"
          >Vérifier l’espace disque avant de restaurer.</rl-callout
        >
      </article>
    }
  `,
  styles: `
    textarea {
      display: block;
      width: 100%;
      margin-top: var(--rl-space-3);
      background: var(--rl-surface);
      color: var(--rl-text);
      border: 1px solid var(--rl-border-strong);
      border-radius: var(--rl-radius);
      font-family: var(--rl-font-mono);
      font-size: var(--rl-text-small);
      padding: var(--rl-space-3);
    }
    article {
      margin-top: var(--rl-space-3);
    }
  `,
})
export class EditorPage {
  protected readonly mode = signal<'visuel' | 'source'>('visuel');
  protected readonly source =
    '## Restaurer le site\n\n1. Récupérer l’archive depuis la destination.\n2. Restaurer la base : `psql -f dump.sql`\n3. Redémarrer le conteneur du site.';
}
