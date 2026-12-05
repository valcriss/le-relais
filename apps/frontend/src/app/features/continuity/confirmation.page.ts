import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { DOCUMENT } from '@angular/common';
import { toProblem } from '../../core/api';
import { ContinuityApi } from '../../core/continuity-api';
import { CalloutComponent, LogoComponent } from '../../design-system';

/**
 * Confirmation de présence par lien personnel. Le jeton vit dans le fragment d'URL (jamais envoyé au serveur ni
 * journalisé) ; l'ouverture de la page ne change rien : seul le bouton confirme (POST).
 */
@Component({
  selector: 'rl-confirmation-page',
  imports: [MatButtonModule, CalloutComponent, LogoComponent],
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
      <h1>{{ simulation ? 'Simulation : confirmer ma présence' : 'Confirmer ma présence' }}</h1>
      @if (simulation) {
        <rl-callout kind="info" title="Simulation. ">
          Cette confirmation est fictive : elle n’a aucun effet sur le plan réel.
        </rl-callout>
      }
      @if (done()) {
        <p role="status">Merci, votre présence est confirmée. Vous pouvez fermer cette page.</p>
      } @else if (!token()) {
        <p role="alert">
          Ce lien est incomplet. Ouvrez-le depuis le message reçu, sans le modifier.
        </p>
      } @else {
        <p>Confirmez que tout va bien. Aucune autre information n’est demandée.</p>
        @if (error()) {
          <p class="rl-error" role="alert">{{ error() }}</p>
        }
        <button mat-flat-button type="button" [disabled]="busy()" (click)="confirm()">
          Je confirme ma présence
        </button>
      }
    </main>
  `,
})
export class ConfirmationPage {
  private readonly api = inject(ContinuityApi);
  private readonly doc = inject(DOCUMENT);
  protected readonly simulation = inject(ActivatedRoute).snapshot.data['simulation'] === true;
  protected readonly token = signal('');
  protected readonly done = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  constructor() {
    const hash = this.doc.location.hash;
    const m = /^#t=([A-Za-z0-9_-]+)$/.exec(hash);
    if (m) this.token.set(m[1]!);
    // Le jeton quitte la barre d'adresse et l'historique dès la lecture.
    if (hash) this.doc.defaultView?.history.replaceState(null, '', this.doc.location.pathname);
  }

  protected async confirm(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.api.confirmWithToken(this.token(), this.simulation);
      this.token.set('');
      this.done.set(true);
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }
}
