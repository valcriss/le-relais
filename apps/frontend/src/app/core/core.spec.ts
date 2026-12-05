import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AuthApi, ApiProblem, csrfInterceptor, toProblem } from './api';
import { anonymousGuard, authGuard, homeGuard, logoutGuard, setupOpenGuard } from './guards';
import { SessionService } from './session.service';
import { SessionStore } from './session.store';
import { HttpErrorResponse } from '@angular/common/http';

function http() {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      provideHttpClient(withInterceptors([csrfInterceptor])),
      provideHttpClientTesting(),
    ],
  });
  return TestBed.inject(HttpTestingController);
}

describe('toProblem', () => {
  it('reprend le code et le message de l’API', () => {
    const p = toProblem(
      new HttpErrorResponse({
        status: 403,
        error: { code: 'forbidden', message: 'Accès refusé.' },
      }),
    );
    expect(p).toBeInstanceOf(ApiProblem);
    expect([p.status, p.code, p.message]).toEqual([403, 'forbidden', 'Accès refusé.']);
  });
  it('distingue serveur injoignable et erreur sans corps exploitable', () => {
    expect(toProblem(new HttpErrorResponse({ status: 0 })).message).toContain('injoignable');
    expect(toProblem(new HttpErrorResponse({ status: 500, error: 'x' })).message).toBe(
      'Une erreur est survenue.',
    );
  });
  it('conserve une ApiProblem existante (non-régression : message perdu dans les dialogues)', () => {
    const p = new ApiProblem(401, 'invalid_credentials', 'Code invalide.');
    expect(toProblem(p)).toBe(p);
  });
  it('convertit toute autre erreur en erreur générique', () => {
    expect(toProblem(new Error('x')).code).toBe('unknown');
  });
});

describe('csrfInterceptor', () => {
  it('ajoute le jeton CSRF aux seules mutations de l’API', () => {
    const ctl = http();
    const client = TestBed.inject(HttpClient);
    const store = TestBed.inject(SessionStore);

    client.post('/api/v1/x', {}).subscribe();
    expect(ctl.expectOne('/api/v1/x').request.headers.has('X-CSRF-Token')).toBe(false); // pas de jeton

    store.set('full', 'tok');
    client.post('/api/v1/y', {}).subscribe();
    expect(ctl.expectOne('/api/v1/y').request.headers.get('X-CSRF-Token')).toBe('tok');
    client.get('/api/v1/z').subscribe();
    expect(ctl.expectOne('/api/v1/z').request.headers.has('X-CSRF-Token')).toBe(false);
    client.post('https://autre.test/api', {}).subscribe();
    expect(ctl.expectOne('https://autre.test/api').request.headers.has('X-CSRF-Token')).toBe(false);
    ctl.verify();
  });
});

describe('AuthApi', () => {
  const cases: [string, (a: AuthApi) => Promise<unknown>, string, string][] = [
    ['setupStatus', (a) => a.setupStatus(), 'GET', '/api/v1/setup/status'],
    [
      'setupStart',
      (a) =>
        a.setupStart({
          setupToken: 't',
          firstName: 'a',
          lastName: 'b',
          email: 'e@x.test',
          password: 'p',
          passwordConfirmation: 'p',
        }),
      'POST',
      '/api/v1/setup/start',
    ],
    ['setupProgress', (a) => a.setupProgress(), 'GET', '/api/v1/setup/progress'],
    ['setupTotp', (a) => a.setupTotp('123456'), 'POST', '/api/v1/setup/totp'],
    [
      'setupPasskeyOptions',
      (a) => a.setupPasskeyOptions(),
      'POST',
      '/api/v1/setup/passkey/options',
    ],
    [
      'setupPasskeyVerify',
      (a) => a.setupPasskeyVerify({ id: 'x' }, 'n'),
      'POST',
      '/api/v1/setup/passkey/verify',
    ],
    [
      'setupPasskeyVerify sans nom',
      (a) => a.setupPasskeyVerify({ id: 'x' }),
      'POST',
      '/api/v1/setup/passkey/verify',
    ],
    ['setupRecoveryCodes', (a) => a.setupRecoveryCodes(), 'POST', '/api/v1/setup/recovery-codes'],
    ['setupComplete', (a) => a.setupComplete(), 'POST', '/api/v1/setup/complete'],
    ['session', (a) => a.session(), 'GET', '/api/v1/auth/session'],
    ['login', (a) => a.login('e', 'p'), 'POST', '/api/v1/auth/login'],
    ['totp', (a) => a.totp('1'), 'POST', '/api/v1/auth/totp'],
    ['recovery', (a) => a.recovery('c'), 'POST', '/api/v1/auth/recovery'],
    ['passkeyOptions', (a) => a.passkeyOptions(), 'POST', '/api/v1/auth/passkey/options'],
    ['passkeyVerify', (a) => a.passkeyVerify({}), 'POST', '/api/v1/auth/passkey/verify'],
    ['stepUp', (a) => a.stepUp('1'), 'POST', '/api/v1/auth/step-up'],
    ['logout', (a) => a.logout(), 'POST', '/api/v1/auth/logout'],
    ['sessions', (a) => a.sessions(), 'GET', '/api/v1/auth/sessions'],
    ['revokeSession', (a) => a.revokeSession('a/b'), 'DELETE', '/api/v1/auth/sessions/a%2Fb'],
    ['revokeOthers', (a) => a.revokeOthers(), 'POST', '/api/v1/auth/sessions/revoke-all'],
    ['passkeys', (a) => a.passkeys(), 'GET', '/api/v1/auth/passkeys'],
    ['addPasskeyOptions', (a) => a.addPasskeyOptions(), 'POST', '/api/v1/auth/passkeys/options'],
    [
      'addPasskeyVerify',
      (a) => a.addPasskeyVerify({}, 'n'),
      'POST',
      '/api/v1/auth/passkeys/verify',
    ],
    [
      'addPasskeyVerify sans nom',
      (a) => a.addPasskeyVerify({}),
      'POST',
      '/api/v1/auth/passkeys/verify',
    ],
    ['removePasskey', (a) => a.removePasskey('p'), 'DELETE', '/api/v1/auth/passkeys/p'],
    ['recoveryStatus', (a) => a.recoveryStatus(), 'GET', '/api/v1/auth/recovery-codes'],
    [
      'regenerateRecovery',
      (a) => a.regenerateRecovery(),
      'POST',
      '/api/v1/auth/recovery-codes/regenerate',
    ],
    ['loginHistory', (a) => a.loginHistory(), 'GET', '/api/v1/auth/login-history'],
    ['lockdown', (a) => a.lockdown(), 'GET', '/api/v1/security/lockdown'],
    ['activateLockdown', (a) => a.activateLockdown(), 'POST', '/api/v1/security/lockdown'],
    ['liftLockdown', (a) => a.liftLockdown(), 'DELETE', '/api/v1/security/lockdown'],
  ];

  it.each(cases)('%s appelle la bonne route', async (_n, call, method, url) => {
    const ctl = http();
    const p = call(TestBed.inject(AuthApi));
    const req = ctl.expectOne(url);
    expect(req.request.method).toBe(method);
    req.flush({ ok: true });
    await expect(p).resolves.toEqual({ ok: true });
  });

  it('transmet le nom de la Passkey seulement s’il est fourni', () => {
    const ctl = http();
    const api = TestBed.inject(AuthApi);
    void api.setupPasskeyVerify({ id: 'x' }, 'Clé');
    expect(ctl.expectOne('/api/v1/setup/passkey/verify').request.body).toEqual({
      response: { id: 'x' },
      name: 'Clé',
    });
  });

  it('convertit les erreurs HTTP en ApiProblem', async () => {
    const ctl = http();
    const p = TestBed.inject(AuthApi).login('e', 'p');
    ctl
      .expectOne('/api/v1/auth/login')
      .flush({ code: 'invalid_credentials', message: 'Non.' }, { status: 401, statusText: 'x' });
    await expect(p).rejects.toMatchObject({ status: 401, code: 'invalid_credentials' });
  });
});

describe('SessionService et SessionStore', () => {
  function setup(api: Partial<Record<keyof AuthApi, unknown>>) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: AuthApi, useValue: api }] });
    return { svc: TestBed.inject(SessionService), store: TestBed.inject(SessionStore) };
  }

  it('reflète une session complète puis anonyme', async () => {
    const { svc, store } = setup({
      session: vi
        .fn()
        .mockResolvedValueOnce({ authenticated: true, stage: 'full', csrfToken: 'c' })
        .mockResolvedValueOnce({ authenticated: false, stage: 'mfa_pending' })
        .mockResolvedValueOnce({ authenticated: false })
        .mockResolvedValueOnce({ authenticated: false, stage: 'setup' }),
    });
    await svc.refresh();
    expect([store.status(), store.csrf(), store.authenticated()]).toEqual(['full', 'c', true]);
    await svc.refresh();
    expect([store.status(), store.csrf(), store.authenticated()]).toEqual([
      'mfa_pending',
      null,
      false,
    ]);
    await svc.refresh();
    expect(store.status()).toBe('anonymous');
    await svc.refresh();
    expect(store.status()).toBe('setup');
  });

  it('considère la session anonyme si le serveur est injoignable', async () => {
    const { svc, store } = setup({ session: vi.fn().mockRejectedValue(new Error('x')) });
    store.set('full', 'c');
    await svc.refresh();
    expect(store.status()).toBe('anonymous');
  });

  it('la déconnexion vide l’état client même si le serveur échoue', async () => {
    const { svc, store } = setup({ logout: vi.fn().mockRejectedValue(new Error('x')) });
    store.set('full', 'c');
    await expect(svc.logout()).rejects.toThrow();
    expect([store.status(), store.csrf()]).toEqual(['anonymous', null]);
    const ok = setup({ logout: vi.fn().mockResolvedValue(undefined) });
    ok.store.set('full', 'c');
    await ok.svc.logout();
    expect(ok.store.status()).toBe('anonymous');
  });
});

describe('gardes de route', () => {
  function setup(session: { status: string; closed?: boolean | 'error' }) {
    TestBed.resetTestingModule();
    const store = {
      status: vi.fn(() => session.status),
      authenticated: vi.fn(() => session.status === 'full'),
    };
    const svc = {
      refresh: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
    };
    const api = {
      setupStatus: vi.fn(async () => {
        if (session.closed === 'error') throw new Error('x');
        return { closed: session.closed ?? true };
      }),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: SessionStore, useValue: store },
        { provide: SessionService, useValue: svc },
        { provide: AuthApi, useValue: api },
      ],
    });
    const router = TestBed.inject(Router);
    const run = async (g: typeof homeGuard) =>
      TestBed.runInInjectionContext(() => g({} as never, {} as never));
    const url = (r: unknown) => router.serializeUrl(r as never);
    return { svc, run, url };
  }

  it('l’accueil oriente selon la session et l’état de l’installation', async () => {
    let t = setup({ status: 'full' });
    expect(t.url(await t.run(homeGuard))).toBe('/securite');
    t = setup({ status: 'setup' });
    expect(t.url(await t.run(homeGuard))).toBe('/installation');
    TestBed.resetTestingModule();
    t = setup({ status: 'anonymous', closed: false });
    expect(t.url(await t.run(homeGuard))).toBe('/installation');
    TestBed.resetTestingModule();
    t = setup({ status: 'anonymous', closed: true });
    expect(t.url(await t.run(homeGuard))).toBe('/connexion');
    TestBed.resetTestingModule();
    t = setup({ status: 'anonymous', closed: 'error' });
    expect(t.url(await t.run(homeGuard))).toBe('/connexion');
  });

  it('authGuard exige une session complète (rafraîchie si inconnue)', async () => {
    let t = setup({ status: 'full' });
    expect(await t.run(authGuard)).toBe(true);
    TestBed.resetTestingModule();
    t = setup({ status: 'unknown' });
    expect(t.url(await t.run(authGuard))).toBe('/connexion');
    expect(t.svc.refresh).toHaveBeenCalled();
    TestBed.resetTestingModule();
    t = setup({ status: 'mfa_pending' });
    expect(t.url(await t.run(authGuard))).toBe('/connexion');
    expect(t.svc.refresh).not.toHaveBeenCalled();
  });

  it('l’assistant n’est ouvert que tant que l’installation n’est pas terminée', async () => {
    let t = setup({ status: 'anonymous', closed: false });
    expect(await t.run(setupOpenGuard)).toBe(true);
    TestBed.resetTestingModule();
    t = setup({ status: 'anonymous', closed: true });
    expect(t.url(await t.run(setupOpenGuard))).toBe('/connexion');
  });

  it('la page de connexion renvoie un utilisateur connecté vers le centre de sécurité', async () => {
    let t = setup({ status: 'full' });
    expect(t.url(await t.run(anonymousGuard))).toBe('/securite');
    TestBed.resetTestingModule();
    t = setup({ status: 'anonymous' });
    expect(await t.run(anonymousGuard)).toBe(true);
  });

  it('la déconnexion révoque la session puis renvoie vers la connexion', async () => {
    const t = setup({ status: 'full' });
    expect(t.url(await t.run(logoutGuard))).toBe('/connexion');
    expect(t.svc.logout).toHaveBeenCalled();
  });
});
