import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { CalloutComponent, IconComponent, PageHeaderComponent } from '../../design-system';

@Component({
  selector: 'rl-referent-page',
  imports: [MatButtonModule, CalloutComponent, IconComponent, PageHeaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <rl-page-header
      title="Bonjour, Camille Exemple"
      subtitle="Espace de personne de confiance (données fictives)"
    />
    <rl-callout kind="info" title="Pourquoi vous voyez cet espace">
      Le propriétaire n’a pas répondu à plusieurs demandes. Cela ne signifie pas qu’il est décédé :
      suivez les consignes préparées pour vous.
    </rl-callout>
    <a mat-flat-button href="#commencer"><rl-icon name="book-open" /> Commencer ici</a>
    <h2 id="commencer">Votre tableau de bord</h2>
    <ul class="rl-grid counters">
      <li><strong>3</strong><span>dossiers accessibles</span></li>
      <li><strong>5</strong><span>démarches à faire</span></li>
      <li><strong>2</strong><span>archives disponibles</span></li>
    </ul>
    <h2>Actions prioritaires</h2>
    <ul class="actions">
      <li><rl-icon name="list-checks" /> Prévenir l’hébergeur (échéance : 7 jours)</li>
      <li><rl-icon name="download" /> Télécharger l’archive du site exemple</li>
    </ul>
  `,
  styles: `
    ul {
      list-style: none;
      padding: 0;
      margin: 0;
    }
    .counters li {
      border-left: 3px solid var(--rl-primary);
      padding: var(--rl-space-1) var(--rl-space-3);
    }
    .counters strong {
      display: block;
      font-size: var(--rl-text-h2);
    }
    .actions li {
      padding: var(--rl-space-2) 0;
      border-bottom: 1px solid var(--rl-border);
    }
    a[mat-flat-button] {
      margin-top: var(--rl-space-2);
    }
  `,
})
export class ReferentPage {}
