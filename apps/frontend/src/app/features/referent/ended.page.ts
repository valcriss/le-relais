import { ChangeDetectionStrategy, Component } from '@angular/core';
import { LogoComponent } from '../../design-system';

/** Page neutre : n'indique ni la cause (lien révoqué, session expirée, plan inactif) ni l'existence d'un espace. */
@Component({
  selector: 'rl-access-ended-page',
  imports: [LogoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      max-width: 36rem;
      margin: var(--rl-space-6) auto;
      padding: 0 var(--rl-space-4);
    }
  `,
  template: `
    <rl-logo />
    <main id="main">
      <h1>Accès terminé</h1>
      <p>
        Cet accès n’est pas ou plus disponible. Pour y revenir, rouvrez le lien personnel reçu par
        e-mail.
      </p>
    </main>
  `,
})
export class AccessEndedPage {}
