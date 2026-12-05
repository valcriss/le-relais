import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  CalloutComponent,
  IconComponent,
  PageHeaderComponent,
  StatusBadgeComponent,
} from '../../design-system';

@Component({
  selector: 'rl-application-page',
  imports: [
    MatButtonModule,
    IconComponent,
    PageHeaderComponent,
    StatusBadgeComponent,
    CalloutComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <rl-page-header
      title="Site vitrine exemple"
      subtitle="Application web et base de données associée"
      [crumbs]="[
        { label: 'Dossiers', link: '/prototype/dossiers' },
        { label: 'Infrastructure OVH' },
        { label: 'Site vitrine exemple' },
      ]"
    >
      <button mat-stroked-button type="button"><rl-icon name="power" /> Démarrer</button>
      <button mat-stroked-button type="button"><rl-icon name="refresh-cw" /> Redémarrer</button>
      <button mat-flat-button type="button"><rl-icon name="download" /> Exporter</button>
    </rl-page-header>
    <rl-callout kind="warning" title="Action sensible">
      Un arrêt interrompt le service. Une confirmation explicite sera demandée. Aucune suppression
      n’est possible.
    </rl-callout>
    <h2>Ressources déclarées</h2>
    <table class="rl-table">
      <thead>
        <tr>
          <th>Ressource</th>
          <th>Type</th>
          <th>État</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><rl-icon name="container" /> web-exemple</td>
          <td>Conteneur</td>
          <td><rl-status-badge kind="success">En marche</rl-status-badge></td>
        </tr>
        <tr>
          <td><rl-icon name="database" /> base-exemple</td>
          <td>Base PostgreSQL</td>
          <td><rl-status-badge kind="success">En marche</rl-status-badge></td>
        </tr>
        <tr>
          <td><rl-icon name="files" /> uploads-exemple</td>
          <td>Volume</td>
          <td><rl-status-badge>Inconnu</rl-status-badge></td>
        </tr>
      </tbody>
    </table>
  `,
})
export class ApplicationPage {}
