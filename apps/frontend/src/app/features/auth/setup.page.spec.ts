import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ApiProblem, AuthApi } from '../../core/api';
import { SessionStore } from '../../core/session.store';
import { SetupPage } from './setup.page';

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
  step(): number;
  error(): string;
  busy(): boolean;
  manualKey(): string;
  qrUrl(): string | null;
  passkeys(): string[];
  codes(): string[];
  copied(): boolean;
  account: { setValue(v: object): void; controls: { password: { value: string } } };
  totp: { setValue(v: string): void };
  passkeyName: { setValue(v: string): void };
  saved: { setValue(v: boolean): void };
  submitAccount(e: Event): Promise<void>;
  submitTotp(e: Event): Promise<void>;
  addPasskey(): Promise<void>;
  toCodes(): void;
  generateCodes(): Promise<void>;
  copyCodes(): Promise<void>;
  finish(): Promise<void>;
  ngOnInit(): Promise<void>;
}

const VALID = {
  setupToken: 'jeton',
  firstName: 'Camille',
  lastName: 'Exemple',
  email: 'moi@exemple.test',
  password: 'une phrase de passe',
  passwordConfirmation: 'une phrase de passe',
};

function create(api: Partial<Record<keyof AuthApi, unknown>>, status: string = 'anonymous') {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthApi, useValue: api },
      { provide: WebAuthnClient, useValue: webauthn },
    ],
  });
  TestBed.inject(SessionStore).set(status as never, null);
  const router = TestBed.inject(Router);
  vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
  const f = TestBed.createComponent(SetupPage);
  f.detectChanges();
  return {
    f,
    c: f.componentInstance as unknown as Internals,
    router,
    store: TestBed.inject(SessionStore),
  };
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:qr');
  URL.revokeObjectURL = vi.fn();
});

describe('SetupPage', () => {
  it('refuse un formulaire incomplet sans appeler le serveur', async () => {
    const api = { setupStart: vi.fn() };
    const { c } = create(api);
    await c.submitAccount(new Event('submit'));
    expect(c.error()).toContain('Complétez');
    expect(api.setupStart).not.toHaveBeenCalled();
  });

  it('parcours complet : compte, TOTP, Passkey, codes, fin', async () => {
    const api = {
      setupStart: vi.fn().mockResolvedValue({
        csrfToken: 'csrf',
        totpUri: 'otpauth://totp/Relais:moi?secret=ABCDEF&issuer=Relais',
        totpQrSvg: '<svg/>',
      }),
      setupTotp: vi.fn().mockResolvedValue(undefined),
      setupPasskeyOptions: vi.fn().mockResolvedValue({ options: { challenge: 'c' } }),
      setupPasskeyVerify: vi.fn().mockResolvedValue({ name: 'Passkey 1' }),
      setupRecoveryCodes: vi
        .fn()
        .mockResolvedValue({ codes: ['AAAA-AAAA-AAAA-AAAA', 'BBBB-BBBB-BBBB-BBBB'] }),
      setupComplete: vi.fn().mockResolvedValue({ csrfToken: 'full' }),
    };
    const { f, c, router, store } = create(api);

    c.account.setValue(VALID);
    await c.submitAccount(new Event('submit'));
    expect(c.step()).toBe(2);
    expect(c.manualKey()).toBe('ABCDEF');
    expect(c.qrUrl()).toBe('blob:qr');
    expect(store.status()).toBe('setup');
    expect(c.account.controls.password.value).toBe(''); // mot de passe effacé du formulaire

    await c.submitTotp(new Event('submit')); // code vide : refusé
    expect(c.error()).toContain('6 chiffres');
    c.totp.setValue('123456');
    await c.submitTotp(new Event('submit'));
    expect(c.step()).toBe(3);

    c.passkeyName.setValue('  Clé  ');
    await c.addPasskey();
    expect(api.setupPasskeyVerify).toHaveBeenCalledWith({ id: 'cred' }, 'Clé');
    expect(c.passkeys()).toEqual(['Passkey 1']);
    await c.addPasskey();
    expect(api.setupPasskeyVerify).toHaveBeenLastCalledWith({ id: 'cred' }, undefined);

    c.toCodes();
    expect(c.step()).toBe(4);
    await c.finish(); // rien généré
    expect(c.error()).toContain('Générez');
    await c.generateCodes();
    expect(c.codes()).toHaveLength(2);
    await c.finish(); // non confirmé
    expect(api.setupComplete).not.toHaveBeenCalled();
    c.saved.setValue(true);
    await c.finish();
    expect(api.setupComplete).toHaveBeenCalled();
    expect(c.codes()).toEqual([]); // codes effacés de la mémoire après la fin
    expect(store.status()).toBe('full');
    expect(router.navigateByUrl).toHaveBeenCalledWith('/securite');
    f.destroy();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:qr');
  });

  it('affiche l’erreur du serveur à chaque étape sans détail technique', async () => {
    const problem = new ApiProblem(403, 'setup_token_invalid', 'Accès refusé.');
    const api = { setupStart: vi.fn().mockRejectedValue(problem) };
    const { c } = create(api);
    c.account.setValue(VALID);
    await c.submitAccount(new Event('submit'));
    expect(c.error()).toBe('Accès refusé.');
    expect(c.busy()).toBe(false);
    expect(c.step()).toBe(1);
  });

  it('une erreur non API (Passkey annulée) est affichée telle quelle', async () => {
    const api = { setupPasskeyOptions: vi.fn().mockResolvedValue({ options: {} }) };
    webauthn.create.mockRejectedValueOnce(new Error('Opération annulée.'));
    const { c } = create(api);
    await c.addPasskey();
    expect(c.error()).toBe('Opération annulée.');
    webauthn.create.mockRejectedValueOnce('inattendu');
    await c.addPasskey();
    expect(c.error()).toBe('Une erreur est survenue.');
  });

  it('copie les codes dans le presse-papiers, ou signale l’échec', async () => {
    const { c } = create({ setupRecoveryCodes: vi.fn().mockResolvedValue({ codes: ['A', 'B'] }) });
    await c.generateCodes();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await c.copyCodes();
    expect(writeText).toHaveBeenCalledWith('A\nB');
    expect(c.copied()).toBe(true);
    writeText.mockRejectedValueOnce(new Error('x'));
    await c.copyCodes();
    expect(c.error()).toContain('Copie impossible');
  });

  it('reprise après rechargement : seule une étape validée côté serveur est reprise', async () => {
    let t = create(
      {
        setupProgress: vi
          .fn()
          .mockResolvedValue({ totpConfirmed: true, passkeys: 2, recoveryCodesGenerated: false }),
      },
      'setup',
    );
    await t.c.ngOnInit();
    expect(t.c.step()).toBe(4);
    expect(t.c.passkeys()).toHaveLength(2);

    TestBed.resetTestingModule();
    t = create(
      {
        setupProgress: vi
          .fn()
          .mockResolvedValue({ totpConfirmed: true, passkeys: 0, recoveryCodesGenerated: false }),
      },
      'setup',
    );
    await t.c.ngOnInit();
    expect(t.c.step()).toBe(3);

    TestBed.resetTestingModule();
    t = create(
      {
        setupProgress: vi
          .fn()
          .mockResolvedValue({ totpConfirmed: false, passkeys: 0, recoveryCodesGenerated: false }),
      },
      'setup',
    );
    await t.c.ngOnInit();
    expect(t.c.step()).toBe(1);

    TestBed.resetTestingModule();
    t = create({ setupProgress: vi.fn().mockRejectedValue(new Error('x')) }, 'setup');
    await t.c.ngOnInit();
    expect(t.store.status()).toBe('anonymous');
  });

  it('sans session de setup, ne tente aucune reprise', async () => {
    const api = { setupProgress: vi.fn() };
    const { c } = create(api, 'anonymous');
    await c.ngOnInit();
    expect(api.setupProgress).not.toHaveBeenCalled();
  });
});

import { button, click, flush, submit, type } from './dom.testing';

describe('SetupPage (rendu et saisie réels)', () => {
  it('conduit l’utilisateur de bout en bout par le DOM', async () => {
    const api = {
      setupStart: vi.fn().mockResolvedValue({
        csrfToken: 'csrf',
        totpUri: 'otpauth://totp/R:m?secret=ABCDEF',
        totpQrSvg: '<svg/>',
      }),
      setupTotp: vi.fn().mockResolvedValue(undefined),
      setupPasskeyOptions: vi.fn().mockResolvedValue({ options: {} }),
      setupPasskeyVerify: vi.fn().mockResolvedValue({ name: 'Clé du bureau' }),
      setupRecoveryCodes: vi.fn().mockResolvedValue({ codes: ['AAAA-AAAA-AAAA-AAAA'] }),
      setupComplete: vi.fn().mockResolvedValue({ csrfToken: 'full' }),
    };
    const { f, router } = create(api);
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('Créer le propriétaire');

    // Étape 1 : erreur de validation affichée dans une zone d'alerte.
    await submit(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Complétez');
    for (const [name, v] of Object.entries(VALID)) type(el, `input[formcontrolname="${name}"]`, v);
    await submit(f);

    // Étape 2 : QR, clé manuelle, code.
    expect(el.querySelector('h1')?.textContent).toContain('Application d’authentification');
    expect(el.querySelector('[data-testid="totp-secret"]')?.textContent).toBe('ABCDEF');
    expect(el.querySelector('img')?.getAttribute('alt')).toContain('QR');
    type(el, 'input[inputmode="numeric"]', '123456');
    await submit(f);

    // Étape 3 : « Continuer » inactif sans Passkey.
    expect(el.querySelector('h1')?.textContent).toContain('Enregistrer une Passkey');
    expect(button(el, /Continuer/).disabled).toBe(true);
    await click(f, /Enregistrer une Passkey/);
    expect(el.querySelector('ul[aria-label="Passkeys enregistrées"]')?.textContent).toContain(
      'Clé du bureau',
    );
    await click(f, /Continuer/);

    // Étape 4 : codes affichés, confirmation obligatoire.
    expect(el.querySelector('h1')?.textContent).toContain('Codes de récupération');
    await click(f, /Générer les codes/);
    expect(el.querySelector('ol[aria-label="Codes de récupération"]')?.textContent).toContain(
      'AAAA-AAAA-AAAA-AAAA',
    );
    expect(button(el, /Terminer/).disabled).toBe(true);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    await click(f, /Copier les codes/);
    expect(el.textContent).toContain('Codes copiés');
    await click(f, /Régénérer/);
    const box = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await flush(f);
    await click(f, /Terminer/);
    expect(router.navigateByUrl).toHaveBeenCalledWith('/securite');
  });
});
