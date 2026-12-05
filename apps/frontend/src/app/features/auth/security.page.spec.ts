import { TestBed } from '@angular/core/testing';
import { ApiProblem, AuthApi } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { WebAuthnClient } from '../../core/webauthn';
import { SecurityPage } from './security.page';

const webauthn = {
  create: vi.fn(async () => ({ id: 'cred' })),
  get: vi.fn(),
};

interface Internals {
  sessions(): unknown[];
  passkeys(): unknown[];
  recovery(): { remaining: number } | null;
  history(): unknown[];
  lockdown(): { active: boolean };
  newCodes(): string[];
  message(): string;
  error(): string;
  passkeyName: { setValue(v: string): void };
  date(iso: string | null): string;
  method(k: string): string;
  ngOnInit(): Promise<void>;
  revokeSession(s: { id: string }): Promise<void>;
  revokeOthers(): Promise<void>;
  addPasskey(): Promise<void>;
  removePasskey(p: { id: string; name: string }): Promise<void>;
  regenerate(): Promise<void>;
  copyCodes(): Promise<void>;
  hideCodes(): void;
  activateLockdown(): Promise<void>;
  liftLockdown(): Promise<void>;
}

const SESSION = {
  id: 's1',
  createdAt: '2026-12-05T10:00:00Z',
  lastSeenAt: '2026-12-05T10:05:00Z',
  userAgent: null,
  ip: null,
  current: false,
};
const PASSKEY = {
  id: 'p1',
  name: 'Clé',
  createdAt: '2026-12-05T10:00:00Z',
  lastUsedAt: null,
  deviceType: 'singleDevice',
  backedUp: false,
};

function api(over: Record<string, unknown> = {}) {
  return {
    sessions: vi.fn().mockResolvedValue([SESSION]),
    passkeys: vi.fn().mockResolvedValue([PASSKEY]),
    recoveryStatus: vi.fn().mockResolvedValue({ remaining: 10, total: 10 }),
    loginHistory: vi.fn().mockResolvedValue([
      {
        id: 'e1',
        at: '2026-12-05T10:00:00Z',
        result: 'success',
        method: 'totp',
        ip: null,
        userAgent: null,
      },
    ]),
    lockdown: vi.fn().mockResolvedValue({ active: false, since: null }),
    revokeSession: vi.fn().mockResolvedValue(undefined),
    revokeOthers: vi.fn().mockResolvedValue({ revoked: 1 }),
    addPasskeyOptions: vi.fn().mockResolvedValue({ options: {} }),
    addPasskeyVerify: vi.fn().mockResolvedValue(PASSKEY),
    removePasskey: vi.fn().mockResolvedValue(undefined),
    regenerateRecovery: vi.fn().mockResolvedValue({ codes: ['A', 'B'] }),
    activateLockdown: vi.fn().mockResolvedValue({ active: true, since: 'x' }),
    liftLockdown: vi.fn().mockResolvedValue({ active: false, since: null }),
    ...over,
  };
}

async function create(
  a: ReturnType<typeof api>,
  confirm = true,
  reauth: 'direct' | 'cancel' = 'direct',
) {
  TestBed.configureTestingModule({
    providers: [
      { provide: AuthApi, useValue: a },
      { provide: WebAuthnClient, useValue: webauthn },
      {
        provide: Dialogs,
        useValue: {
          confirm: vi.fn(async () => confirm),
          withReauth: vi.fn(async (fn: () => Promise<unknown>) =>
            reauth === 'cancel' ? undefined : fn(),
          ),
        },
      },
    ],
  });
  const f = TestBed.createComponent(SecurityPage);
  f.detectChanges();
  const c = f.componentInstance as unknown as Internals;
  await new Promise((r) => setTimeout(r)); // laisse se terminer le chargement initial
  f.detectChanges();
  return { f, c, el: f.nativeElement as HTMLElement };
}

describe('SecurityPage', () => {
  it('charge sessions, Passkeys, codes, historique et verrouillage', async () => {
    const { c, el } = await create(api());
    expect([c.sessions().length, c.passkeys().length, c.history().length]).toEqual([1, 1, 1]);
    expect(c.recovery()?.remaining).toBe(10);
    expect(el.textContent).toContain('Centre de sécurité');
    expect(el.textContent).toContain('10 sur 10 restants');
  });

  it('affiche une erreur si le chargement échoue', async () => {
    const { c } = await create(
      api({ sessions: vi.fn().mockRejectedValue(new ApiProblem(500, 'x', 'Panne.')) }),
    );
    expect(c.error()).toBe('Panne.');
  });

  it('formate les dates et les méthodes', async () => {
    const { c } = await create(api());
    expect(c.date(null)).toBe('Jamais');
    expect(c.date('2026-12-05T10:00:00Z')).toMatch(/\d/);
    expect(c.method('passkey')).toBe('Mot de passe et Passkey');
    expect(c.method('autre')).toBe('autre');
  });

  it('révoque une session, puis recharge', async () => {
    const a = api();
    const { c } = await create(a);
    await c.revokeSession(SESSION);
    expect(a.revokeSession).toHaveBeenCalledWith('s1');
    expect(c.message()).toBe('Session révoquée.');
    expect(a.sessions).toHaveBeenCalledTimes(2);
  });

  it('révoque toutes les autres sessions seulement après confirmation', async () => {
    const a = api();
    await (await create(a, false)).c.revokeOthers();
    expect(a.revokeOthers).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const b = api();
    await (await create(b, true)).c.revokeOthers();
    expect(b.revokeOthers).toHaveBeenCalled();
  });

  it('ajoute une Passkey (réauthentification incluse) et efface le nom saisi', async () => {
    const a = api();
    const { c } = await create(a);
    c.passkeyName.setValue(' Clé 2 ');
    await c.addPasskey();
    expect(a.addPasskeyVerify).toHaveBeenCalledWith({ id: 'cred' }, 'Clé 2');
    await c.addPasskey();
    expect(a.addPasskeyVerify).toHaveBeenLastCalledWith({ id: 'cred' }, undefined);
    expect(c.message()).toBe('Passkey enregistrée.');
  });

  it('annule l’ajout si la réauthentification est refusée', async () => {
    const a = api();
    const { c } = await create(a, true, 'cancel');
    await c.addPasskey();
    expect(a.addPasskeyVerify).not.toHaveBeenCalled();
    expect(c.message()).toBe('');
    expect(c.error()).toBe('');
  });

  it('supprime une Passkey après confirmation ; erreur API affichée', async () => {
    const a = api();
    const { c } = await create(a);
    await c.removePasskey(PASSKEY);
    expect(a.removePasskey).toHaveBeenCalledWith('p1');
    TestBed.resetTestingModule();
    const b = api({
      removePasskey: vi
        .fn()
        .mockRejectedValue(
          new ApiProblem(409, 'last_passkey', 'La dernière Passkey ne peut pas être supprimée.'),
        ),
    });
    const t = await create(b);
    await t.c.removePasskey(PASSKEY);
    expect(t.c.error()).toContain('dernière Passkey');
    TestBed.resetTestingModule();
    const n = api();
    await (await create(n, false)).c.removePasskey(PASSKEY);
    expect(n.removePasskey).not.toHaveBeenCalled();
  });

  it('régénère les codes : affichés une fois puis masqués', async () => {
    const a = api();
    const { c, f } = await create(a);
    await c.regenerate();
    expect(c.newCodes()).toEqual(['A', 'B']);
    f.detectChanges();
    expect((f.nativeElement as HTMLElement).textContent).toContain(
      'ne seront plus jamais affichés',
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await c.copyCodes();
    expect(writeText).toHaveBeenCalledWith('A\nB');
    expect(c.message()).toBe('Codes copiés.');
    writeText.mockRejectedValueOnce(new Error('x'));
    await c.copyCodes();
    expect(c.error()).toContain('Copie impossible');
    c.hideCodes();
    expect(c.newCodes()).toEqual([]);
  });

  it('ne régénère pas sans confirmation, ni si la réauthentification est refusée', async () => {
    const a = api();
    await (await create(a, false)).c.regenerate();
    expect(a.regenerateRecovery).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const b = api();
    const t = await create(b, true, 'cancel');
    await t.c.regenerate();
    expect(t.c.newCodes()).toEqual([]);
  });

  it('active puis lève le verrouillage d’urgence', async () => {
    const a = api({
      lockdown: vi
        .fn()
        .mockResolvedValueOnce({ active: false, since: null })
        .mockResolvedValue({ active: true, since: '2026-12-05T10:00:00Z' }),
    });
    const { c, f } = await create(a);
    await c.activateLockdown();
    f.detectChanges();
    expect(c.lockdown().active).toBe(true);
    expect((f.nativeElement as HTMLElement).textContent).toContain('Verrouillage actif');
    await c.liftLockdown();
    expect(a.liftLockdown).toHaveBeenCalled();
    TestBed.resetTestingModule();
    const n = api();
    await (await create(n, false)).c.activateLockdown();
    expect(n.activateLockdown).not.toHaveBeenCalled();
  });

  it('une erreur non API est remplacée par un message générique', async () => {
    const a = api({ revokeSession: vi.fn().mockRejectedValue('x') });
    const { c } = await create(a);
    await c.revokeSession(SESSION);
    expect(c.error()).toBe('Une erreur est survenue.');
  });
});

import { click, flush } from './dom.testing';

describe('SecurityPage (rendu et actions réels)', () => {
  it('affiche les tableaux et déclenche les actions par les boutons', async () => {
    const a = api({
      sessions: vi
        .fn()
        .mockResolvedValue([
          { ...SESSION, current: true },
          SESSION,
          { ...SESSION, id: 's3', userAgent: 'Firefox', ip: '10.0.0.1' },
        ]),
      passkeys: vi.fn().mockResolvedValue([
        PASSKEY,
        {
          ...PASSKEY,
          id: 'p2',
          name: 'Seconde',
          backedUp: true,
          lastUsedAt: '2026-12-05T10:00:00Z',
        },
      ]),
      recoveryStatus: vi.fn().mockResolvedValue({ remaining: 2, total: 10 }),
      loginHistory: vi.fn().mockResolvedValue([
        {
          id: 'e1',
          at: '2026-12-05T10:00:00Z',
          result: 'success',
          method: 'totp',
          ip: '1.2.3.4',
          userAgent: null,
        },
        {
          id: 'e2',
          at: '2026-12-05T10:00:00Z',
          result: 'failure',
          method: 'password',
          ip: null,
          userAgent: null,
        },
      ]),
    });
    const { f, el } = await create(a);
    expect(el.textContent).toContain('Session actuelle');
    expect(el.textContent).toContain('Synchronisée');
    expect(el.textContent).toContain('Liée à l’appareil');
    expect(el.textContent).toContain('Échec');
    expect(el.textContent).toContain('2 sur 10 restants');

    await click(f, /^Révoquer$/);
    expect(a.revokeSession).toHaveBeenCalled();
    await click(f, /Révoquer toutes les autres/);
    expect(a.revokeOthers).toHaveBeenCalled();
    await click(f, /Ajouter une Passkey/);
    expect(a.addPasskeyVerify).toHaveBeenCalled();
    await click(f, /Supprimer/);
    expect(a.removePasskey).toHaveBeenCalled();
    await click(f, /Verrouiller en urgence/);
    expect(a.activateLockdown).toHaveBeenCalled();
    await click(f, /Régénérer les codes/);
    expect(el.querySelector('ol[aria-label="Nouveaux codes de secours"]')).not.toBeNull();
    await click(f, /Copier les codes/);
    await click(f, /Masquer les codes/);
    await flush(f);
    expect(el.querySelector('ol[aria-label="Nouveaux codes de secours"]')).toBeNull();
  });

  it('propose de lever un verrouillage actif', async () => {
    const a = api({
      lockdown: vi.fn().mockResolvedValue({ active: true, since: '2026-12-05T10:00:00Z' }),
    });
    const { f, el } = await create(a);
    expect(el.textContent).toContain('Verrouillage actif');
    await click(f, /Lever le verrouillage/);
    expect(a.liftLockdown).toHaveBeenCalled();
  });
});
