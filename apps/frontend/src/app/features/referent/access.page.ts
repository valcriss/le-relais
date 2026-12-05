import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { toProblem } from '../../core/api';
import { ReferentApi } from '../../core/referent-api';
import { LogoComponent } from '../../design-system';

/**
 * Entrée par lien personnel. Le jeton vit dans le fragment (jamais envoyé au serveur par la navigation) et est
 * effacé de la barre d'adresse dès la lecture ; seule l'action explicite ouvre une session.
 */
@Component({
  selector: 'rl-access-page',
  imports: [MatButtonModule, LogoComponent],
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
      <h1>Accès à l’espace des personnes de confiance</h1>
      @if (!token()) {
        <p role="alert">
          Ce lien est incomplet. Ouvrez-le depuis le message reçu, sans le modifier.
        </p>
      } @else {
        <p>
          Vous avez reçu ce lien parce que vous êtes une personne de confiance désignée. L’accès
          n’est ouvert que lorsque le plan de continuité est actif.
        </p>
        @if (error()) {
          <p class="rl-error" role="alert">{{ error() }}</p>
        }
        <button mat-flat-button type="button" [disabled]="busy()" (click)="enter()">
          Ouvrir mon espace
        </button>
      }
    </main>
  `,
})
export class AccessPage {
  private readonly api = inject(ReferentApi);
  private readonly router = inject(Router);
  private readonly doc = inject(DOCUMENT);
  protected readonly token = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  constructor() {
    const hash = this.doc.location.hash;
    const m = /^#t=([A-Za-z0-9_-]+)$/.exec(hash);
    if (m) this.token.set(m[1]!);
    if (hash) this.doc.defaultView?.history.replaceState(null, '', this.doc.location.pathname);
  }

  protected async enter(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.api.exchange(this.token());
      this.token.set('');
      await this.router.navigateByUrl('/referent/accueil');
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }
}
