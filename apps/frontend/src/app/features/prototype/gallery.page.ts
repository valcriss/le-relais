import { ChangeDetectionStrategy, Component } from '@angular/core';
import { PageHeaderComponent } from '../../design-system';
import { GALLERY } from './fake-data';

@Component({
  selector: 'rl-gallery-page',
  imports: [PageHeaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <rl-page-header
      title="Galerie"
      subtitle="Souvenirs — miniatures générées à la demande (images fictives)"
    />
    <ul class="rl-grid">
      @for (g of items; track g.label) {
        <li>
          <button type="button" [attr.aria-label]="'Ouvrir ' + g.label">
            <span class="thumb" [style.--hue]="g.hue"></span>
            <span>{{ g.label }}</span>
          </button>
        </li>
      }
    </ul>
  `,
  styles: `
    ul {
      list-style: none;
      padding: 0;
      margin: 0;
    }
    button {
      all: unset;
      cursor: pointer;
      display: block;
      width: 100%;
      font-size: var(--rl-text-small);
      border-radius: var(--rl-radius);
      &:focus-visible {
        outline: 2px solid var(--rl-focus);
        outline-offset: 2px;
      }
    }
    .thumb {
      display: block;
      aspect-ratio: 4 / 3;
      border-radius: var(--rl-radius);
      border: 1px solid var(--rl-border);
      background: var(--rl-hover);
      margin-bottom: var(--rl-space-1);
    }
  `,
})
export class GalleryPage {
  protected readonly items = GALLERY;
}
