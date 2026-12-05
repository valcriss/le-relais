import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { IconComponent, PageHeaderComponent, StatusBadgeComponent } from '../../design-system';
import { DOCS } from './fake-data';

@Component({
  selector: 'rl-documents-page',
  imports: [MatButtonModule, IconComponent, PageHeaderComponent, StatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <rl-page-header title="Documents" subtitle="Dossier : Documents personnels">
      <button mat-flat-button type="button"><rl-icon name="file-text" /> Nouveau document</button>
    </rl-page-header>
    <table class="rl-table">
      <caption class="rl-sr-only">
        Documents du dossier
      </caption>
      <thead>
        <tr>
          <th>Nom</th>
          <th>Type</th>
          <th>Modifié le</th>
          <th>État</th>
        </tr>
      </thead>
      <tbody>
        @for (d of docs; track d.name) {
          <tr>
            <td><rl-icon name="file-text" /> {{ d.name }}</td>
            <td>{{ d.kind }}</td>
            <td>{{ d.updated }}</td>
            <td>
              <rl-status-badge [kind]="d.state">{{ d.stateLabel }}</rl-status-badge>
            </td>
          </tr>
        }
      </tbody>
    </table>
  `,
})
export class DocumentsPage {
  protected readonly docs = DOCS;
}
