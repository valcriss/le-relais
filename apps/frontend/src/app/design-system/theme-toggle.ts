import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { IconComponent } from './icon';
import { ThemeService, type ThemePreference } from './theme.service';

@Component({
  selector: 'rl-theme-toggle',
  imports: [MatButtonToggleModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-button-toggle-group
      aria-label="Thème d’affichage"
      [value]="theme.preference()"
      (change)="theme.set($event.value)"
      hideSingleSelectionIndicator
    >
      @for (o of options; track o.value) {
        <mat-button-toggle [value]="o.value" [aria-label]="o.label" [title]="o.label">
          <rl-icon [name]="o.icon" />
        </mat-button-toggle>
      }
    </mat-button-toggle-group>
  `,
})
export class ThemeToggleComponent {
  protected readonly theme = inject(ThemeService);
  protected readonly options: {
    value: ThemePreference;
    label: string;
    icon: 'sun' | 'moon' | 'monitor';
  }[] = [
    { value: 'light', label: 'Thème clair', icon: 'sun' },
    { value: 'dark', label: 'Thème sombre', icon: 'moon' },
    { value: 'system', label: 'Thème du système', icon: 'monitor' },
  ];
}
