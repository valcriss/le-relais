import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import type { DirectoryEntry } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { ReferentApi } from '../../core/referent-api';
import { EmptyStateComponent, PageHeaderComponent } from '../../design-system';

/** Annuaire : uniquement les personnes qui ont choisi de partager leurs coordonnées (et vous-même). */
@Component({
  selector: 'rl-referent-directory-page',
  imports: [PageHeaderComponent, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <rl-page-header title="Annuaire" subtitle="Les autres personnes de confiance" />
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    <ul>
      @for (p of people(); track p.id) {
        <li>
          <strong>{{ p.displayName }}</strong>{{ p.self ? ' (vous)' : '' }}
          @if (p.label) {
            — {{ p.label }}
          }
          @if (p.phone) {
            · {{ p.phone }}
          }
          @for (m of p.emails; track m) {
            · {{ m }}
          }
        </li>
      }
    </ul>
    @if (people().length === 0 && !error()) {
      <rl-empty-state icon="users" title="Aucune coordonnée partagée" />
    }
  `,
})
export class ReferentDirectoryPage implements OnInit {
  private readonly api = inject(ReferentApi);
  protected readonly people = signal<DirectoryEntry[]>([]);
  protected readonly error = signal('');
  async ngOnInit(): Promise<void> {
    try {
      this.people.set(await this.api.directory());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
