import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { IconComponent, type IconName } from './icon';

export type CalloutKind = 'info' | 'warning' | 'danger' | 'success';
const ICONS: Record<CalloutKind, IconName> = {
  info: 'info',
  warning: 'triangle-alert',
  danger: 'circle-x',
  success: 'circle-check',
};

/** Encadré documentaire (info, avertissement, danger, succès). */
@Component({
  selector: 'rl-callout',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'note', '[class]': '"kind-" + kind()' },
  template: `<rl-icon [name]="icon()" [size]="18" />
    <div>
      <strong>{{ title() }}</strong><ng-content />
    </div>`,
  styles: `
    :host {
      display: flex;
      gap: var(--rl-space-3);
      padding: var(--rl-space-3) var(--rl-space-4);
      border-radius: var(--rl-radius);
      border-left: 4px solid var(--c);
      background: var(--bg);
      margin: var(--rl-space-3) 0;
    }
    rl-icon {
      color: var(--c);
      margin-top: 2px;
    }
    strong {
      display: block;
    }
    :host(.kind-info) {
      --c: var(--rl-info);
      --bg: var(--rl-info-subtle);
    }
    :host(.kind-warning) {
      --c: var(--rl-warning);
      --bg: var(--rl-warning-subtle);
    }
    :host(.kind-danger) {
      --c: var(--rl-danger);
      --bg: var(--rl-danger-subtle);
    }
    :host(.kind-success) {
      --c: var(--rl-success);
      --bg: var(--rl-success-subtle);
    }
  `,
})
export class CalloutComponent {
  readonly kind = input<CalloutKind>('info');
  readonly title = input.required<string>();
  protected readonly icon = computed(() => ICONS[this.kind()]);
}
