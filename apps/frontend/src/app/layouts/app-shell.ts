import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import {
  IconComponent,
  LogoComponent,
  ThemeToggleComponent,
  type IconName,
} from '../design-system';

export interface NavItem {
  label: string;
  link: string;
  icon: IconName;
}

/** Gabarit commun admin / référents : sidebar permanente (desktop), menu dédié (mobile). */
@Component({
  selector: 'rl-app-shell',
  imports: [
    RouterLink,
    RouterLinkActive,
    RouterOutlet,
    MatButtonModule,
    IconComponent,
    LogoComponent,
    ThemeToggleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown.escape)': 'open.set(false)' },
  templateUrl: './app-shell.html',
  styleUrl: './app-shell.scss',
})
export class AppShellComponent {
  readonly items = input.required<NavItem[]>();
  readonly audience = input('Administration');
  protected readonly open = signal(false);

  /** Un lien d'ancre ne déplace pas le focus dans une SPA : on le fait explicitement. */
  protected skipToContent(event: Event, main: HTMLElement): void {
    event.preventDefault();
    main.focus();
  }
}
