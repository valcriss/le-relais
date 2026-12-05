import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IconComponent } from './icon';

export interface Crumb {
  label: string;
  link?: string;
}

@Component({
  selector: 'rl-breadcrumbs',
  imports: [RouterLink, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav aria-label="Fil d’Ariane">
      <ol>
        @for (c of items(); track $index; let last = $last) {
          <li>
            @if (c.link && !last) {
              <a [routerLink]="c.link">{{ c.label }}</a>
            } @else {
              <span [attr.aria-current]="last ? 'page' : null">{{ c.label }}</span>
            }
            @if (!last) {
              <rl-icon name="chevron-right" [size]="14" />
            }
          </li>
        }
      </ol>
    </nav>
  `,
  styles: `
    ol {
      display: flex;
      flex-wrap: wrap;
      gap: var(--rl-space-1);
      list-style: none;
      margin: 0 0 var(--rl-space-2);
      padding: 0;
      font-size: var(--rl-text-small);
      color: var(--rl-text-subtle);
    }
    li {
      display: inline-flex;
      align-items: center;
      gap: var(--rl-space-1);
    }
    a {
      color: var(--rl-text-subtle);
    }
  `,
})
export class BreadcrumbsComponent {
  readonly items = input.required<Crumb[]>();
}
