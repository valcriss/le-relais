import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { IconComponent, type IconName } from './icon';

export type StatusKind = 'success' | 'warning' | 'danger' | 'info' | 'neutral';
const ICON_BY_KIND: Record<StatusKind, IconName> = {
  success: 'circle-check',
  warning: 'triangle-alert',
  danger: 'circle-x',
  info: 'info',
  neutral: 'clock',
};

/** Statut : icône + texte, jamais la couleur seule. */
@Component({
  selector: 'rl-status-badge',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class]': '"kind-" + kind()' },
  template: `<rl-icon [name]="icon()" [size]="14" /><span><ng-content /></span>`,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: var(--rl-space-1);
      padding: 0 var(--rl-space-2);
      border-radius: var(--rl-radius);
      font-size: var(--rl-text-small);
      font-weight: 500;
      line-height: 1.5rem;
      background: var(--rl-hover);
      color: var(--rl-text);
    }
    :host(.kind-success) {
      background: var(--rl-success-subtle);
      color: var(--rl-success);
    }
    :host(.kind-warning) {
      background: var(--rl-warning-subtle);
      color: var(--rl-warning);
    }
    :host(.kind-danger) {
      background: var(--rl-danger-subtle);
      color: var(--rl-danger);
    }
    :host(.kind-info) {
      background: var(--rl-info-subtle);
      color: var(--rl-info);
    }
  `,
})
export class StatusBadgeComponent {
  readonly kind = input<StatusKind>('neutral');
  protected readonly icon = computed(() => ICON_BY_KIND[this.kind()]);
}
