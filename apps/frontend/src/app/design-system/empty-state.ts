import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { IconComponent, type IconName } from './icon';

/** État vide, erreur ou chargement : message clair et action possible. */
@Component({
  selector: 'rl-empty-state',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <rl-icon [name]="icon()" [size]="24" />
    <h3>{{ title() }}</h3>
    <p class="rl-muted">{{ message() }}</p>
    <ng-content />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      padding: var(--rl-space-8);
      border: 1px dashed var(--rl-border-strong);
      border-radius: var(--rl-radius-lg);
      color: var(--rl-text-subtle);
    }
    h3 {
      color: var(--rl-text);
    }
    p {
      margin: 0 0 var(--rl-space-3);
    }
  `,
})
export class EmptyStateComponent {
  readonly icon = input<IconName>('folder');
  readonly title = input.required<string>();
  readonly message = input('');
}
