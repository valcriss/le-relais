import { WebAuthnError, createPasskey, getPasskey } from './webauthn';

const g = globalThis as unknown as Record<string, unknown>;
const nav = navigator as unknown as Record<string, unknown>;
const toJSON = () => ({ id: 'cred' });

function enable(create: unknown, get: unknown) {
  g['PublicKeyCredential'] = {
    parseCreationOptionsFromJSON: vi.fn((o: unknown) => o),
    parseRequestOptionsFromJSON: vi.fn((o: unknown) => o),
  };
  Object.defineProperty(nav, 'credentials', { value: { create, get }, configurable: true });
}

afterEach(() => {
  delete g['PublicKeyCredential'];
  Object.defineProperty(nav, 'credentials', { value: undefined, configurable: true });
});

describe('WebAuthn (navigateur)', () => {
  it('signale un navigateur sans support', async () => {
    await expect(createPasskey({})).rejects.toThrow('ne gère pas les Passkeys');
    await expect(getPasskey({})).rejects.toBeInstanceOf(WebAuthnError);
  });

  it('refuse un navigateur dépourvu des conversions JSON', async () => {
    g['PublicKeyCredential'] = {};
    Object.defineProperty(nav, 'credentials', { value: {}, configurable: true });
    await expect(createPasskey({})).rejects.toThrow('ne gère pas les Passkeys');
  });

  it('crée et obtient une Passkey au format JSON', async () => {
    enable(vi.fn().mockResolvedValue({ toJSON }), vi.fn().mockResolvedValue({ toJSON }));
    await expect(createPasskey({ challenge: 'c' })).resolves.toEqual({ id: 'cred' });
    await expect(getPasskey({ challenge: 'c' })).resolves.toEqual({ id: 'cred' });
  });

  it('gère l’absence de credential retourné', async () => {
    enable(vi.fn().mockResolvedValue(null), vi.fn().mockResolvedValue(null));
    await expect(createPasskey({})).rejects.toThrow('Aucune Passkey créée');
    await expect(getPasskey({})).rejects.toThrow('Aucune Passkey utilisée');
  });

  it.each([
    ['NotAllowedError', 'annulée ou expirée'],
    ['AbortError', 'annulée ou expirée'],
    ['InvalidStateError', 'déjà enregistré'],
    ['SecurityError', 'pas pu être utilisée'],
  ])('traduit %s en message français', async (name, message) => {
    const fail = vi.fn().mockRejectedValue(new DOMException('x', name));
    enable(fail, fail);
    await expect(createPasskey({})).rejects.toThrow(message);
    await expect(getPasskey({})).rejects.toThrow(message);
  });

  it('traduit une erreur non DOM en message générique', async () => {
    const fail = vi.fn().mockRejectedValue(new Error('boom'));
    enable(fail, fail);
    await expect(createPasskey({})).rejects.toThrow('pas pu être utilisée');
  });
});
