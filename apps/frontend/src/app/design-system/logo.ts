import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Symbole provisoire de transmission : deux flèches complémentaires (logo définitif à réaliser). */
@Component({
  selector: 'rl-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="0 0 32 32" [attr.width]="size()" [attr.height]="size()" aria-hidden="true">
      <path d="M4 11h17l-5-5 2-2 9 9-9 9-2-2 5-5H4z" fill="var(--rl-primary)" />
      <path
        d="M28 21H11l5 5-2 2-9-9 9-9 2 2-5 5h17z"
        fill="var(--rl-primary-dark)"
        opacity="0.85"
        transform="translate(0 0)"
      />
    </svg>
    @if (withText()) {
      <span class="name">Le Relais</span>
    }
  `,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: var(--rl-space-2);
      color: var(--rl-text);
    }
    .name {
      font-weight: 600;
      font-size: var(--rl-text-h3);
    }
  `,
})
export class LogoComponent {
  readonly size = input(28);
  readonly withText = input(true);
}
