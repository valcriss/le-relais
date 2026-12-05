import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { IconComponent, PageHeaderComponent, StatusBadgeComponent } from '../../design-system';
import { RECIPE_STEPS } from './fake-data';

@Component({
  selector: 'rl-recipes-page',
  imports: [MatButtonModule, IconComponent, PageHeaderComponent, StatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <rl-page-header
      title="Recette : export du site exemple"
      subtitle="Opérations visuelles sur ressources déclarées"
    >
      <rl-status-badge kind="success">Validée</rl-status-badge>
      <button mat-flat-button type="button"><rl-icon name="download" /> Lancer l’export</button>
    </rl-page-header>
    <ol>
      @for (s of steps; track s.title; let i = $index) {
        <li>
          <span class="n">{{ i + 1 }}</span>
          <rl-icon [name]="s.icon" [size]="18" />
          <div>
            <strong>{{ s.title }}</strong><span class="rl-muted">{{ s.detail }}</span>
          </div>
        </li>
      }
    </ol>
  `,
  styles: `
    ol {
      list-style: none;
      padding: 0;
      max-width: 40rem;
    }
    li {
      display: flex;
      align-items: center;
      gap: var(--rl-space-3);
      padding: var(--rl-space-3);
      border: 1px solid var(--rl-border);
      border-radius: var(--rl-radius);
      margin-bottom: var(--rl-space-2);
    }
    .n {
      width: 1.5rem;
      height: 1.5rem;
      border-radius: 50%;
      display: inline-grid;
      place-items: center;
      background: var(--rl-primary-subtle);
      color: var(--rl-primary-dark);
      font-weight: 600;
      font-size: var(--rl-text-small);
    }
    div {
      display: flex;
      flex-direction: column;
    }
  `,
})
export class RecipesPage {
  protected readonly steps = RECIPE_STEPS;
}
