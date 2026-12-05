import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { BreadcrumbsComponent, type Crumb } from './breadcrumbs';

/** En-tête de page : fil d'Ariane, titre, sous-titre et zone d'actions. */
@Component({
  selector: 'rl-page-header',
  imports: [BreadcrumbsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (crumbs().length) {
      <rl-breadcrumbs [items]="crumbs()" />
    }
    <div class="row">
      <div>
        <h1>{{ title() }}</h1>
        @if (subtitle()) {
          <p class="rl-muted">{{ subtitle() }}</p>
        }
      </div>
      <div class="actions"><ng-content /></div>
    </div>
  `,
  styles: `
    :host {
      display: block;
      margin-bottom: var(--rl-space-4);
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: var(--rl-space-4);
      flex-wrap: wrap;
    }
    p {
      margin: 0;
    }
    .actions {
      display: flex;
      gap: var(--rl-space-2);
      flex-wrap: wrap;
    }
  `,
})
export class PageHeaderComponent {
  readonly title = input.required<string>();
  readonly subtitle = input('');
  readonly crumbs = input<Crumb[]>([]);
}
