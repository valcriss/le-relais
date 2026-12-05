import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnInit,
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
import { PASSWORD_MIN_LENGTH } from '@relais/contracts';
import { AuthApi, toProblem } from '../../core/api';
import { SessionStore } from '../../core/session.store';
import { WebAuthnClient } from '../../core/webauthn';
import { LogoComponent, ThemeToggleComponent } from '../../design-system';

type Step = 1 | 2 | 3 | 4;
const STEPS = ['Compte', 'Application TOTP', 'Passkey', 'Codes de récupération'];

/** Assistant d'installation : compte, TOTP, Passkey, codes de récupération. Fermé définitivement ensuite. */
@Component({
  selector: 'rl-setup-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    LogoComponent,
    ThemeToggleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './setup.page.html',
  styleUrl: './auth-page.scss',
})
export class SetupPage implements OnInit {
  private readonly api = inject(AuthApi);
  private readonly webauthn = inject(WebAuthnClient);
  private readonly store = inject(SessionStore);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly steps = STEPS;
  protected readonly passwordMin = PASSWORD_MIN_LENGTH;
  protected readonly step = signal<Step>(1);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly qrUrl = signal<string | null>(null);
  protected readonly manualKey = signal('');
  protected readonly passkeys = signal<string[]>([]);
  protected readonly codes = signal<string[]>([]);
  protected readonly copied = signal(false);
  private readonly title = viewChild<ElementRef<HTMLElement>>('title');

  protected readonly account = this.fb.group({
    setupToken: ['', Validators.required],
    firstName: ['', Validators.required],
    lastName: ['', Validators.required],
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(PASSWORD_MIN_LENGTH)]],
    passwordConfirmation: ['', Validators.required],
  });
  protected readonly totp = this.fb.control('', [
    Validators.required,
    Validators.pattern(/^\d{6}$/),
  ]);
  protected readonly passkeyName = this.fb.control('');
  protected readonly saved = this.fb.control(false, Validators.requiredTrue);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.revokeQr());
  }

  async ngOnInit(): Promise<void> {
    // Reprise après rechargement : seule une étape déjà validée côté serveur peut être reprise.
    if (this.store.status() !== 'setup') return;
    try {
      const p = await this.api.setupProgress();
      if (p.totpConfirmed) {
        this.passkeys.set(Array.from({ length: p.passkeys }, (_, i) => `Passkey ${i + 1}`));
        this.go(p.passkeys > 0 ? 4 : 3);
      }
    } catch {
      this.store.clear();
    }
  }

  private go(step: Step): void {
    this.step.set(step);
    this.error.set('');
    afterNextRender(() => this.title()?.nativeElement.focus(), { injector: this.injector });
  }

  private revokeQr(): void {
    const url = this.qrUrl();
    if (url) URL.revokeObjectURL(url);
  }

  /** Exécute une étape : état occupé, message d'erreur lisible, jamais de détail technique. */
  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await action();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected submitAccount(event: Event): Promise<void> {
    event.preventDefault();
    if (this.account.invalid) {
      this.account.markAllAsTouched();
      this.error.set(
        'Complétez tous les champs. Le mot de passe doit compter au moins 12 caractères.',
      );
      return Promise.resolve();
    }
    return this.run(async () => {
      const res = await this.api.setupStart(this.account.getRawValue());
      this.store.set('setup', res.csrfToken);
      this.revokeQr();
      this.qrUrl.set(URL.createObjectURL(new Blob([res.totpQrSvg], { type: 'image/svg+xml' })));
      this.manualKey.set(new URL(res.totpUri).searchParams.get('secret') ?? '');
      this.account.controls.password.reset();
      this.account.controls.passwordConfirmation.reset();
      this.go(2);
    });
  }

  protected submitTotp(event: Event): Promise<void> {
    event.preventDefault();
    if (this.totp.invalid) {
      this.error.set('Saisissez le code à 6 chiffres.');
      return Promise.resolve();
    }
    return this.run(async () => {
      await this.api.setupTotp(this.totp.value);
      this.go(3);
    });
  }

  protected addPasskey(): Promise<void> {
    return this.run(async () => {
      const { options } = await this.api.setupPasskeyOptions();
      const response = await this.webauthn.create(options);
      const created = await this.api.setupPasskeyVerify(
        response,
        this.passkeyName.value.trim() || undefined,
      );
      this.passkeys.update((l) => [...l, created.name]);
      this.passkeyName.reset();
    });
  }

  protected toCodes(): void {
    this.go(4);
  }

  protected generateCodes(): Promise<void> {
    return this.run(async () => {
      this.codes.set((await this.api.setupRecoveryCodes()).codes);
      this.saved.reset(false);
      this.copied.set(false);
    });
  }

  protected async copyCodes(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.codes().join('\n'));
      this.copied.set(true);
    } catch {
      this.error.set('Copie impossible : recopiez les codes à la main.');
    }
  }

  protected finish(): Promise<void> {
    if (this.saved.invalid || this.codes().length === 0) {
      this.error.set('Générez les codes et confirmez les avoir conservés.');
      return Promise.resolve();
    }
    return this.run(async () => {
      const { csrfToken } = await this.api.setupComplete();
      this.codes.set([]);
      this.store.set('full', csrfToken);
      await this.router.navigateByUrl('/securite');
    });
  }
}
