import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { AuthApi, toProblem } from '../../core/api';
import { SessionStore } from '../../core/session.store';
import { WebAuthnClient } from '../../core/webauthn';
import { LogoComponent, ThemeToggleComponent } from '../../design-system';

type Stage = 'credentials' | 'totp' | 'recovery';

/** Connexion : e-mail et mot de passe, puis TOTP, Passkey ou code de secours. */
@Component({
  selector: 'rl-login-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    LogoComponent,
    ThemeToggleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './login.page.html',
  styleUrl: './auth-page.scss',
})
export class LoginPage {
  private readonly api = inject(AuthApi);
  private readonly webauthn = inject(WebAuthnClient);
  private readonly store = inject(SessionStore);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly stage = signal<Stage>('credentials');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  private readonly title = viewChild<ElementRef<HTMLElement>>('title');

  protected readonly credentials = this.fb.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', Validators.required],
  });
  protected readonly totp = this.fb.control('', [
    Validators.required,
    Validators.pattern(/^\d{6}$/),
  ]);
  protected readonly recovery = this.fb.control('', [
    Validators.required,
    Validators.minLength(16),
  ]);

  private go(stage: Stage): void {
    this.stage.set(stage);
    this.error.set('');
    afterNextRender(() => this.title()?.nativeElement.focus(), { injector: this.injector });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await action();
    } catch (e) {
      const problem = toProblem(e);
      // Session intermédiaire expirée ou refusée : retour à la première étape.
      if (
        this.stage() !== 'credentials' &&
        problem.status === 401 &&
        problem.code === 'unauthorized'
      ) {
        this.go('credentials');
      }
      this.error.set(e instanceof Error ? e.message : problem.message);
    } finally {
      this.busy.set(false);
    }
  }

  private async enter(csrfToken: string): Promise<void> {
    this.store.set('full', csrfToken);
    this.totp.reset();
    this.recovery.reset();
    await this.router.navigateByUrl('/securite');
  }

  protected submitCredentials(event: Event): Promise<void> {
    event.preventDefault();
    if (this.credentials.invalid) {
      this.error.set('Saisissez une adresse e-mail et un mot de passe.');
      return Promise.resolve();
    }
    return this.run(async () => {
      const { email, password } = this.credentials.getRawValue();
      const res = await this.api.login(email, password);
      this.store.set('mfa_pending', res.csrfToken);
      this.credentials.controls.password.reset();
      this.go('totp');
    });
  }

  protected submitTotp(event: Event): Promise<void> {
    event.preventDefault();
    if (this.totp.invalid) {
      this.error.set('Saisissez le code à 6 chiffres.');
      return Promise.resolve();
    }
    return this.run(async () => this.enter((await this.api.totp(this.totp.value)).csrfToken));
  }

  protected submitRecovery(event: Event): Promise<void> {
    event.preventDefault();
    if (this.recovery.invalid) {
      this.error.set('Saisissez un code de secours complet.');
      return Promise.resolve();
    }
    return this.run(async () =>
      this.enter((await this.api.recovery(this.recovery.value)).csrfToken),
    );
  }

  protected usePasskey(): Promise<void> {
    return this.run(async () => {
      const { options } = await this.api.passkeyOptions();
      const response = await this.webauthn.get(options);
      await this.enter((await this.api.passkeyVerify(response)).csrfToken);
    });
  }

  protected showRecovery(): void {
    this.go('recovery');
  }

  protected showTotp(): void {
    this.go('totp');
  }

  protected restart(): void {
    this.store.clear();
    this.go('credentials');
  }
}
