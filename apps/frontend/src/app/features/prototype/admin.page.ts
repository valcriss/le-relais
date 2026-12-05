import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import {
  CalloutComponent,
  IconComponent,
  PageHeaderComponent,
  StatusBadgeComponent,
} from '../../design-system';

@Component({
  selector: 'rl-admin-page',
  imports: [
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CalloutComponent,
    IconComponent,
    PageHeaderComponent,
    StatusBadgeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <rl-page-header title="Administration" subtitle="Plan de continuité et sécurité" />
    <h2>Plan de continuité</h2>
    <form class="row" (submit)="$event.preventDefault()">
      <mat-form-field appearance="outline">
        <mat-label>Première demande (N jours)</mat-label>
        <input matInput type="number" value="30" />
      </mat-form-field>
      <mat-form-field appearance="outline">
        <mat-label>Demandes suivantes (X jours)</mat-label>
        <input matInput type="number" value="7" />
      </mat-form-field>
      <button mat-flat-button type="submit">Enregistrer</button>
    </form>
    <h2>Centre de sécurité</h2>
    <table class="rl-table">
      <thead>
        <tr>
          <th>Élément</th>
          <th>État</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><rl-icon name="key-round" /> Passkey</td>
          <td><rl-status-badge kind="success">Enregistrée</rl-status-badge></td>
        </tr>
        <tr>
          <td><rl-icon name="shield-check" /> TOTP</td>
          <td><rl-status-badge kind="success">Actif</rl-status-badge></td>
        </tr>
        <tr>
          <td><rl-icon name="mail" /> SMTP</td>
          <td><rl-status-badge kind="danger">Test en échec</rl-status-badge></td>
        </tr>
      </tbody>
    </table>
    <rl-callout kind="danger" title="Verrouillage d’urgence">
      Bloque toutes les sessions et liens des référents. L’état du plan reste inchangé.
    </rl-callout>
    <button mat-stroked-button type="button">Verrouiller</button>
  `,
  styles: `
    .row {
      display: flex;
      gap: var(--rl-space-3);
      flex-wrap: wrap;
      align-items: baseline;
    }
  `,
})
export class AdminPage {}
