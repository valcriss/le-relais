import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  CalloutComponent,
  IconComponent,
  PageHeaderComponent,
  StatusBadgeComponent,
} from '../../design-system';

@Component({
  selector: 'rl-dashboard-page',
  imports: [
    PageHeaderComponent,
    StatusBadgeComponent,
    CalloutComponent,
    IconComponent,
    MatButtonModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <rl-page-header
      title="Tableau de bord"
      subtitle="Vue d’ensemble du plan de continuité (données fictives)"
    >
      <button mat-stroked-button type="button"><rl-icon name="refresh-cw" /> Actualiser</button>
    </rl-page-header>
    <rl-callout kind="success" title="Plan armé en simulation">
      Prochaine demande de confirmation prévue dans 12 jours.
    </rl-callout>
    <h2>Indicateurs</h2>
    <table class="rl-table">
      <thead>
        <tr>
          <th>Élément</th>
          <th>État</th>
          <th>Détail</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>Plan de continuité</td>
          <td><rl-status-badge kind="success">Actif en simulation</rl-status-badge></td>
          <td>Demande 1 sur 3 envoyée</td>
        </tr>
        <tr>
          <td>Agent exemple-01</td>
          <td><rl-status-badge kind="success">Connecté</rl-status-badge></td>
          <td>Dernier contact il y a 2 minutes</td>
        </tr>
        <tr>
          <td>Dernière sauvegarde</td>
          <td><rl-status-badge kind="warning">Ancienne</rl-status-badge></td>
          <td>Il y a 9 jours</td>
        </tr>
        <tr>
          <td>Envoi des e-mails</td>
          <td><rl-status-badge kind="danger">Échec du test</rl-status-badge></td>
          <td>Vérifier la configuration SMTP</td>
        </tr>
      </tbody>
    </table>
  `,
})
export class DashboardPage {}
