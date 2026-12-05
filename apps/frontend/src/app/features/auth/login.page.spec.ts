import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ApiProblem, AuthApi } from '../../core/api';
import { SessionStore } from '../../core/session.store';
import { LoginPage } from './login.page';

import { WebAuthnClient } from '../../core/webauthn';

const webauthn = {
  create: vi.fn(async () => ({ id: 'cred' })),
  get: vi.fn(async () => ({ id: 'assertion' })),
};

beforeEach(() => {
  webauthn.create.mockClear();
  webauthn.get.mockClear();
});

interface Internals {
  stage(): string;
  error(): string;
  busy(): boolean;
  credentials: { setValue(v: object): void; controls: { password: { value: string } } };
  totp: { setValue(v: string): void; value: string };
  recovery: { setValue(v: string): void };
  submitCredentials(e: Event): Promise<void>;
  submitTotp(e: Event): Promise<void>;
  submitRecovery(e: Event): Promise<void>;
  usePasskey(): Promise<void>;
  showRecovery(): void;
  showTotp(): void;
  restart(): void;
}

function create(api: Partial<Record<keyof AuthApi, unknown>>) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthApi, useValue: api },
      { provide: WebAuthnClient, useValue: webauthn },
    ],
  });
  const router = TestBed.inject(Router);
  vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
  const f = TestBed.createComponent(LoginPage);
  f.detectChanges();
  return {
    f,
    c: f.componentInstance as unknown as Internals,
    router,
    store: TestBed.inject(SessionStore),
  };
}

const login = { mfaRequired: true, methods: ['totp'], csrfToken: 'pending' };
const CREDS = { email: 'moi@exemple.test', password: 'secret' };

describe('LoginPage', () => {
  it('refuse des champs vides', async () => {
    const api = { login: vi.fn() };
    const { c } = create(api);
    await c.submitCredentials(new Event('submit'));
    expect(c.error()).toContain('adresse e-mail');
    expect(api.login).not.toHaveBeenCalled();
  });

  it('mot de passe puis TOTP : session complète et redirection', async () => {
    const api = {
      login: vi.fn().mockResolvedValue(login),
      totp: vi.fn().mockResolvedValue({ csrfToken: 'full' }),
    };
    const { c, router, store } = create(api);
    c.credentials.setValue(CREDS);
    await c.submitCredentials(new Event('submit'));
    expect(c.stage()).toBe('totp');
    expect(store.status()).toBe('mfa_pending');
    expect(c.credentials.controls.password.value).toBe('');

    await c.submitTotp(new Event('submit'));
    expect(c.error()).toContain('6 chiffres');
    c.totp.setValue('123456');
    await c.submitTotp(new Event('submit'));
    expect(store.status()).toBe('full');
    expect(store.csrf()).toBe('full');
    expect(router.navigateByUrl).toHaveBeenCalledWith('/dossiers');
  });

  it('code de secours : validation puis connexion', async () => {
    const api = {
      login: vi.fn().mockResolvedValue(login),
      recovery: vi.fn().mockResolvedValue({ csrfToken: 'full' }),
    };
    const { c, router } = create(api);
    c.credentials.setValue(CREDS);
    await c.submitCredentials(new Event('submit'));
    c.showRecovery();
    expect(c.stage()).toBe('recovery');
    await c.submitRecovery(new Event('submit'));
    expect(c.error()).toContain('complet');
    c.recovery.setValue('AAAA-AAAA-AAAA-AAAA');
    await c.submitRecovery(new Event('submit'));
    expect(api.recovery).toHaveBeenCalledWith('AAAA-AAAA-AAAA-AAAA');
    expect(router.navigateByUrl).toHaveBeenCalledWith('/dossiers');
    c.showTotp();
    expect(c.stage()).toBe('totp');
  });

  it('Passkey : options, assertion, vérification', async () => {
    const api = {
      login: vi.fn().mockResolvedValue(login),
      passkeyOptions: vi.fn().mockResolvedValue({ options: { challenge: 'c' } }),
      passkeyVerify: vi.fn().mockResolvedValue({ csrfToken: 'full' }),
    };
    const { c, router } = create(api);
    c.credentials.setValue(CREDS);
    await c.submitCredentials(new Event('submit'));
    await c.usePasskey();
    expect(api.passkeyVerify).toHaveBeenCalledWith({ id: 'assertion' });
    expect(router.navigateByUrl).toHaveBeenCalledWith('/dossiers');
  });

  it('Passkey annulée : message lisible, reste sur le second facteur', async () => {
    const api = {
      login: vi.fn().mockResolvedValue(login),
      passkeyOptions: vi.fn().mockResolvedValue({ options: {} }),
    };
    webauthn.get.mockRejectedValueOnce(new Error('Opération annulée ou expirée. Réessayez.'));
    const { c } = create(api);
    c.credentials.setValue(CREDS);
    await c.submitCredentials(new Event('submit'));
    await c.usePasskey();
    expect(c.error()).toContain('annulée');
    expect(c.stage()).toBe('totp');
  });

  it('erreur de mot de passe : message du serveur, pas de changement d’étape', async () => {
    const api = {
      login: vi
        .fn()
        .mockRejectedValue(
          new ApiProblem(401, 'invalid_credentials', 'Identifiants ou code invalides.'),
        ),
    };
    const { c } = create(api);
    c.credentials.setValue(CREDS);
    await c.submitCredentials(new Event('submit'));
    expect(c.error()).toBe('Identifiants ou code invalides.');
    expect(c.stage()).toBe('credentials');
    expect(c.busy()).toBe(false);
  });

  it('session intermédiaire expirée : retour à la première étape', async () => {
    const api = {
      login: vi.fn().mockResolvedValue(login),
      totp: vi
        .fn()
        .mockRejectedValue(new ApiProblem(401, 'unauthorized', 'Authentification requise.')),
    };
    const { c } = create(api);
    c.credentials.setValue(CREDS);
    await c.submitCredentials(new Event('submit'));
    c.totp.setValue('123456');
    await c.submitTotp(new Event('submit'));
    expect(c.stage()).toBe('credentials');
    expect(c.error()).toBe('Authentification requise.');
  });

  it('un code TOTP faux (401 invalid_credentials) laisse l’utilisateur sur l’étape', async () => {
    const api = {
      login: vi.fn().mockResolvedValue(login),
      totp: vi
        .fn()
        .mockRejectedValue(
          new ApiProblem(401, 'invalid_credentials', 'Identifiants ou code invalides.'),
        ),
    };
    const { c } = create(api);
    c.credentials.setValue(CREDS);
    await c.submitCredentials(new Event('submit'));
    c.totp.setValue('123456');
    await c.submitTotp(new Event('submit'));
    expect(c.stage()).toBe('totp');
  });

  it('« Recommencer » abandonne la session intermédiaire', async () => {
    const { c, store } = create({ login: vi.fn().mockResolvedValue(login) });
    c.credentials.setValue(CREDS);
    await c.submitCredentials(new Event('submit'));
    c.restart();
    expect(c.stage()).toBe('credentials');
    expect(store.status()).toBe('anonymous');
  });
});

import { button, click, flush, submit, type } from './dom.testing';

describe('LoginPage (rendu et saisie réels)', () => {
  it('parcourt les trois étapes par le DOM, avec alertes d’erreur', async () => {
    const api = {
      login: vi.fn().mockResolvedValue({ mfaRequired: true, methods: [], csrfToken: 'p' }),
      totp: vi.fn().mockResolvedValue({ csrfToken: 'full' }),
      recovery: vi.fn().mockResolvedValue({ csrfToken: 'full' }),
      passkeyOptions: vi.fn().mockResolvedValue({ options: {} }),
      passkeyVerify: vi.fn().mockResolvedValue({ csrfToken: 'full' }),
    };
    const { f, router } = create(api);
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('Connexion');
    await submit(f);
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    type(el, 'input[type="email"]', 'moi@exemple.test');
    type(el, 'input[type="password"]', 'secret');
    await submit(f);

    expect(el.querySelector('h1')?.textContent).toContain('Second facteur');
    await submit(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('6 chiffres');
    await click(f, /Utiliser une Passkey/);
    expect(router.navigateByUrl).toHaveBeenCalledWith('/dossiers');

    await click(f, /code de secours/);
    expect(el.querySelector('h1')?.textContent).toContain('Code de secours');
    await submit(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('complet');
    type(el, 'input[autocomplete="off"]', 'AAAA-AAAA-AAAA-AAAA');
    await submit(f);
    expect(api.recovery).toHaveBeenCalled();
    await click(f, /Retour au code TOTP/);
    type(el, 'input[inputmode="numeric"]', '123456');
    await submit(f);
    expect(api.totp).toHaveBeenCalledWith('123456');
    await click(f, /Recommencer/);
    await flush(f);
    expect(button(el, /Continuer/)).toBeTruthy();
  });
});
