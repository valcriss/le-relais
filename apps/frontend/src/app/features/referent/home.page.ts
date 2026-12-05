import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { DashboardView, TaskStatus } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { ReferentApi, ReferentStore } from '../../core/referent-api';
import { EmptyStateComponent, PageHeaderComponent } from '../../design-system';
import { PRIORITY_LABEL, STATUS_LABEL } from './labels';

const ORDER: TaskStatus[] = ['TODO', 'IN_PROGRESS', 'WAITING', 'BLOCKED', 'DONE', 'DROPPED'];

/** Accueil : message d'accueil, avancement, mes tâches et prochaines priorités. */
@Component({
  selector: 'rl-referent-home-page',
  imports: [RouterLink, PageHeaderComponent, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header
      [title]="'Bonjour ' + (store.session()?.firstName ?? '')"
      [subtitle]="
        'Le plan de continuité de ' + (store.session()?.ownerFirstName ?? '') + ' est actif.'
      "
    />
    @if (store.session()?.welcomeMessage; as w) {
      <p class="welcome">{{ w }}</p>
    }
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (dash(); as d) {
      <section aria-labelledby="avancement">
        <h2 id="avancement">Avancement</h2>
        <p>
          <progress [value]="d.progress" max="100" aria-labelledby="avancement"></progress>
          {{ d.progress }} % des démarches terminées · {{ d.mine }} me concernent ·
          {{ d.folders }} dossier(s) accessible(s)
        </p>
        <ul>
          @for (s of order; track s) {
            <li>{{ statusLabel(s) }} : {{ d.tasks[s] }}</li>
          }
        </ul>
      </section>
      <section aria-labelledby="priorites">
        <h2 id="priorites">Priorités</h2>
        @for (t of d.priority; track t.id) {
          <p>
            <a [routerLink]="['/referent/demarches']" [queryParams]="{ t: t.id }">{{ t.title }}</a>
            — {{ priorityLabel(t.priority) }}, {{ t.folderName }}
          </p>
        } @empty {
          <rl-empty-state
            icon="list-checks"
            title="Aucune démarche prioritaire"
            message="Les démarches d’importance élevée ou critique apparaissent ici."
          />
        }
      </section>
    }
  `,
})
export class ReferentHomePage implements OnInit {
  private readonly api = inject(ReferentApi);
  protected readonly store = inject(ReferentStore);
  protected readonly dash = signal<DashboardView | null>(null);
  protected readonly error = signal('');
  protected readonly order = ORDER;
  protected readonly statusLabel = (s: TaskStatus) => STATUS_LABEL[s];
  protected readonly priorityLabel = (p: string) => PRIORITY_LABEL[p] ?? p;

  async ngOnInit(): Promise<void> {
    try {
      this.dash.set(await this.api.dashboard());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
