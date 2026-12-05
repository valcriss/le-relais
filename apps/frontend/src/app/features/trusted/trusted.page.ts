import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { TrustedEmailView, TrustedUserDetail, TrustedUserSummary } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { TrustedApi } from '../../core/trusted-api';
import { CalloutComponent, PageHeaderComponent } from '../../design-system';

const LINK_LABEL = { none: 'Aucun lien', active: 'Lien actif', revoked: 'Lien révoqué' } as const;

/** Personnes de confiance : profil, adresses vérifiées (un lien personnel par adresse), sessions. */
@Component({
  selector: 'rl-trusted-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CalloutComponent,
    PageHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header
      title="Personnes de confiance"
      subtitle="Chaque adresse vérifiée reçoit son propre lien d’accès à l’activation du plan"
    />
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (notice()) {
      <p role="status">{{ notice() }}</p>
    }
    <ul class="tree">
      @for (p of people(); track p.id) {
        <li>
          <button
            mat-button
            type="button"
            (click)="select(p.id)"
            [attr.aria-pressed]="detail()?.id === p.id"
          >
            {{ p.displayName }}
          </button>
        </li>
      }
    </ul>
    @if (detail(); as d) {
      <section aria-labelledby="profil">
        <h2 id="profil">Profil de {{ d.displayName }}</h2>
        <form (submit)="saveProfile($event)">
          <mat-form-field appearance="outline">
            <mat-label>Nom affiché</mat-label>
            <input matInput [formControl]="displayName" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Prénom (utilisé dans les messages)</mat-label>
            <input matInput [formControl]="firstName" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Libellé (lien avec le propriétaire)</mat-label>
            <input matInput [formControl]="label" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Téléphone</mat-label>
            <input matInput [formControl]="phone" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Message d’accueil</mat-label>
            <textarea matInput [formControl]="welcome" rows="3"></textarea>
          </mat-form-field>
          <label>
            <input type="checkbox" [formControl]="share" /> Partager mes coordonnées avec les autres
            personnes de confiance
          </label>
          <div class="actions">
            <button
              mat-flat-button
              type="submit"
              [disabled]="busy() || displayName.invalid || firstName.invalid"
            >
              Enregistrer
            </button>
          </div>
        </form>
      </section>
      <section aria-labelledby="adresses">
        <h2 id="adresses">Adresses et liens</h2>
        <rl-callout kind="info" title="Lien personnel. ">
          Le lien n’est jamais affiché : il est envoyé par e-mail à l’adresse vérifiée lors de
          l’activation du plan. Le régénérer ou le révoquer coupe aussitôt les sessions ouvertes.
        </rl-callout>
        @for (e of d.emails; track e.id) {
          <div class="row">
            <span>{{ e.email }} — {{ e.verified ? linkLabel(e) : 'à vérifier' }}</span>
            @if (!e.verified) {
              <mat-form-field appearance="outline">
                <mat-label>Code reçu pour {{ e.email }}</mat-label>
                <input
                  matInput
                  inputmode="numeric"
                  maxlength="6"
                  autocomplete="one-time-code"
                  (input)="code.set(value($event))"
                />
              </mat-form-field>
              <button mat-stroked-button type="button" [disabled]="busy()" (click)="verify(e)">
                Vérifier<span class="sr-only"> {{ e.email }}</span>
              </button>
              <button mat-button type="button" [disabled]="busy()" (click)="resend(e)">
                Renvoyer le code<span class="sr-only"> {{ e.email }}</span>
              </button>
            } @else {
              <button mat-stroked-button type="button" [disabled]="busy()" (click)="regenerate(e)">
                Régénérer le lien<span class="sr-only"> {{ e.email }}</span>
              </button>
              @if (e.link === 'active') {
                <button mat-button type="button" [disabled]="busy()" (click)="revoke(e)">
                  Révoquer le lien<span class="sr-only"> {{ e.email }}</span>
                </button>
              }
            }
            <button mat-button type="button" [disabled]="busy()" (click)="remove(e)">
              Retirer<span class="sr-only"> {{ e.email }}</span>
            </button>
          </div>
        } @empty {
          <p>Aucune adresse.</p>
        }
        <form (submit)="addEmail($event)" class="row">
          <mat-form-field appearance="outline">
            <mat-label>Nouvelle adresse (5 au plus)</mat-label>
            <input matInput type="email" [formControl]="newEmail" autocomplete="off" />
          </mat-form-field>
          <button mat-flat-button type="submit" [disabled]="busy() || newEmail.invalid">
            Ajouter
          </button>
        </form>
      </section>
      <section aria-labelledby="sessions">
        <h2 id="sessions">Sessions</h2>
        <p>{{ d.activeSessions }} session(s) ouverte(s).</p>
        <button
          mat-stroked-button
          type="button"
          [disabled]="busy() || d.activeSessions === 0"
          (click)="revokeSessions()"
        >
          Révoquer les sessions
        </button>
      </section>
    }
  `,
})
export class TrustedPage implements OnInit {
  private readonly api = inject(TrustedApi);
  private readonly folders = inject(FoldersApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly people = signal<TrustedUserSummary[]>([]);
  protected readonly detail = signal<TrustedUserDetail | null>(null);
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly busy = signal(false);
  protected readonly code = signal('');
  protected readonly displayName = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required],
  });
  protected readonly firstName = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required],
  });
  protected readonly label = new FormControl('', { nonNullable: true });
  protected readonly phone = new FormControl('', { nonNullable: true });
  protected readonly welcome = new FormControl('', { nonNullable: true });
  protected readonly share = new FormControl(false, { nonNullable: true });
  protected readonly newEmail = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.email],
  });
  protected readonly linkLabel = (e: TrustedEmailView) => LINK_LABEL[e.link];
  protected readonly value = (e: Event) => (e.target as HTMLInputElement).value;

  async ngOnInit(): Promise<void> {
    await this.run(async () => this.people.set(await this.folders.trustedUsers()));
  }

  protected select(id: string): Promise<void> {
    return this.run(async () => this.show(await this.api.detail(id)));
  }
  private show(d: TrustedUserDetail): void {
    this.detail.set(d);
    this.displayName.setValue(d.displayName);
    this.firstName.setValue(d.firstName);
    this.label.setValue(d.label ?? '');
    this.phone.setValue(d.phone ?? '');
    this.welcome.setValue(d.welcomeMessage ?? '');
    this.share.setValue(d.shareContact);
  }
  private reload(id: string): Promise<void> {
    return this.api.detail(id).then((d) => this.show(d));
  }

  protected saveProfile(e: Event): Promise<void> {
    e.preventDefault();
    const d = this.detail()!;
    return this.run(async () => {
      this.show(
        await this.api.updateProfile(d.id, {
          displayName: this.displayName.value.trim(),
          firstName: this.firstName.value.trim(),
          label: this.label.value.trim() || null,
          phone: this.phone.value.trim() || null,
          welcomeMessage: this.welcome.value.trim() || null,
          shareContact: this.share.value,
        }),
      );
      this.people.set(await this.folders.trustedUsers());
      this.notice.set('Profil enregistré.');
    });
  }
  protected addEmail(e: Event): Promise<void> {
    e.preventDefault();
    const d = this.detail()!;
    return this.run(async () => {
      await this.api.addEmail(d.id, this.newEmail.value.trim());
      this.newEmail.reset();
      await this.reload(d.id);
      this.notice.set('Un code de vérification a été envoyé à cette adresse.');
    });
  }
  protected verify(e: TrustedEmailView): Promise<void> {
    const d = this.detail()!;
    return this.run(async () => {
      await this.api.verifyEmail(d.id, e.id, this.code());
      this.code.set('');
      await this.reload(d.id);
      this.notice.set('Adresse vérifiée : son lien est prêt pour l’activation.');
    });
  }
  protected resend(e: TrustedEmailView): Promise<void> {
    const d = this.detail()!;
    return this.run(async () => {
      await this.api.resendCode(d.id, e.id);
      this.notice.set('Nouveau code envoyé.');
    });
  }
  protected regenerate(e: TrustedEmailView): Promise<void> {
    return this.sensitive(
      e,
      (id) => this.api.regenerateLink(id, e.id),
      'Lien régénéré : les anciennes sessions sont coupées.',
    );
  }
  protected revoke(e: TrustedEmailView): Promise<void> {
    return this.sensitive(e, (id) => this.api.revokeLink(id, e.id), 'Lien révoqué.');
  }
  protected remove(e: TrustedEmailView): Promise<void> {
    return this.sensitive(e, (id) => this.api.removeEmail(id, e.id), 'Adresse retirée.');
  }
  protected revokeSessions(): Promise<void> {
    const d = this.detail()!;
    return this.run(async () => {
      const done = await this.dialogs.withReauth(() => this.api.revokeSessions(d.id));
      if (done) {
        await this.reload(d.id);
        this.notice.set(`${done.revoked} session(s) révoquée(s).`);
      }
    });
  }
  private sensitive(
    e: TrustedEmailView,
    action: (id: string) => Promise<unknown>,
    ok: string,
  ): Promise<void> {
    const d = this.detail()!;
    return this.run(async () => {
      const done = await this.dialogs.withReauth(() => action(d.id).then(() => true));
      if (done) {
        await this.reload(d.id);
        this.notice.set(ok);
      }
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      await action();
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }
}
