import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl } from '@angular/forms';
import { ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type {
  LockdownStatus,
  LoginEventSummary,
  PasskeySummary,
  RecoveryCodesStatus,
  SessionSummary,
} from '@relais/contracts';
import { AuthApi, toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { WebAuthnClient } from '../../core/webauthn';
import {
  CalloutComponent,
  IconComponent,
  PageHeaderComponent,
  StatusBadgeComponent,
} from '../../design-system';

const METHODS: Record<string, string> = {
  totp: 'Mot de passe et TOTP',
  passkey: 'Mot de passe et Passkey',
  recovery: 'Mot de passe et code de secours',
  password: 'Mot de passe',
  setup: 'Assistant d’installation',
};

const DATE = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'medium' });

/** Centre de sécurité : sessions, Passkeys, codes de secours, historique, verrouillage d'urgence. */
@Component({
  selector: 'rl-security-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CalloutComponent,
    IconComponent,
    PageHeaderComponent,
    StatusBadgeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './security.page.html',
  styleUrl: './security.page.scss',
})
export class SecurityPage implements OnInit {
  private readonly api = inject(AuthApi);
  private readonly webauthn = inject(WebAuthnClient);
  private readonly dialogs = inject(Dialogs);

  protected readonly sessions = signal<SessionSummary[]>([]);
  protected readonly passkeys = signal<PasskeySummary[]>([]);
  protected readonly recovery = signal<RecoveryCodesStatus | null>(null);
  protected readonly history = signal<LoginEventSummary[]>([]);
  protected readonly lockdown = signal<LockdownStatus>({ active: false, since: null });
  protected readonly newCodes = signal<string[]>([]);
  protected readonly message = signal('');
  protected readonly error = signal('');
  protected readonly passkeyName = new FormControl('', { nonNullable: true });

  ngOnInit(): Promise<void> {
    return this.load();
  }

  protected date(iso: string | null): string {
    return iso ? DATE.format(new Date(iso)) : 'Jamais';
  }

  protected method(key: string): string {
    return METHODS[key] ?? key;
  }

  private async load(): Promise<void> {
    try {
      const [s, p, r, h, l] = await Promise.all([
        this.api.sessions(),
        this.api.passkeys(),
        this.api.recoveryStatus(),
        this.api.loginHistory(),
        this.api.lockdown(),
      ]);
      this.sessions.set(s);
      this.passkeys.set(p);
      this.recovery.set(r);
      this.history.set(h);
      this.lockdown.set(l);
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  /** Exécute une action, rafraîchit les données et affiche un message de résultat ou d'erreur. */
  private async act(success: string, action: () => Promise<unknown>): Promise<void> {
    this.error.set('');
    this.message.set('');
    try {
      if ((await action()) === undefined) return; // annulé (réauthentification refusée)
      this.message.set(success);
      await this.load();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Une erreur est survenue.');
    }
  }

  protected revokeSession(s: SessionSummary): Promise<void> {
    return this.act('Session révoquée.', () =>
      this.dialogs.withReauth(() => this.api.revokeSession(s.id).then(() => true)),
    );
  }

  protected async revokeOthers(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Révoquer les autres sessions',
      message: 'Toutes les sessions sauf celle-ci seront fermées immédiatement.',
      confirmLabel: 'Révoquer',
    });
    if (ok)
      await this.act('Autres sessions révoquées.', () =>
        this.dialogs.withReauth(() => this.api.revokeOthers()),
      );
  }

  protected addPasskey(): Promise<void> {
    return this.act('Passkey enregistrée.', async () => {
      const options = await this.dialogs.withReauth(() => this.api.addPasskeyOptions());
      if (!options) return undefined;
      const response = await this.webauthn.create(options.options);
      const created = await this.api.addPasskeyVerify(
        response,
        this.passkeyName.value.trim() || undefined,
      );
      this.passkeyName.reset();
      return created;
    });
  }

  protected async removePasskey(p: PasskeySummary): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Supprimer la Passkey',
      message: `La Passkey « ${p.name} » ne pourra plus être utilisée pour se connecter.`,
      confirmLabel: 'Supprimer',
    });
    if (ok) {
      await this.act('Passkey supprimée.', () =>
        this.dialogs.withReauth(() => this.api.removePasskey(p.id).then(() => true)),
      );
    }
  }

  protected async regenerate(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Régénérer les codes de secours',
      message:
        'Les codes actuels cesseront immédiatement de fonctionner. Les nouveaux ne seront affichés qu’une fois.',
      confirmLabel: 'Régénérer',
    });
    if (!ok) return;
    await this.act(
      'Nouveaux codes générés. Conservez-les maintenant : ils ne seront plus affichés.',
      async () => {
        const res = await this.dialogs.withReauth(() => this.api.regenerateRecovery());
        if (res) this.newCodes.set(res.codes);
        return res;
      },
    );
  }

  protected async copyCodes(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.newCodes().join('\n'));
      this.message.set('Codes copiés.');
    } catch {
      this.error.set('Copie impossible : recopiez les codes à la main.');
    }
  }

  protected hideCodes(): void {
    this.newCodes.set([]);
  }

  protected async activateLockdown(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Verrouillage d’urgence',
      message:
        'Toutes les autres sessions sont fermées et les accès des référents sont bloqués. L’état du plan reste inchangé. Vous restez connecté.',
      confirmLabel: 'Verrouiller',
    });
    if (ok)
      await this.act('Verrouillage d’urgence activé.', () =>
        this.dialogs.withReauth(() => this.api.activateLockdown()),
      );
  }

  protected liftLockdown(): Promise<void> {
    return this.act('Verrouillage levé.', () =>
      this.dialogs.withReauth(() => this.api.liftLockdown()),
    );
  }
}
