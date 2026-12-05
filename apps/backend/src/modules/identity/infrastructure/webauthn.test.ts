import { beforeEach, describe, expect, it, vi } from 'vitest';

const lib = vi.hoisted(() => ({
  verifyRegistrationResponse: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
  generateRegistrationOptions: vi.fn(),
  generateAuthenticationOptions: vi.fn(),
}));
vi.mock('@simplewebauthn/server', () => lib);

import { WebAuthn } from './webauthn.js';

const webauthn = new WebAuthn({
  rpId: 'localhost',
  rpName: 'Test',
  origin: 'http://localhost:4200',
});
const cred = { credentialId: 'abc', publicKey: new Uint8Array(4), counter: 0, transports: [] };

beforeEach(() => vi.resetAllMocks());

describe('WebAuthn (enveloppe)', () => {
  it('exige la user verification à l’enrôlement et à la connexion', async () => {
    lib.generateRegistrationOptions.mockResolvedValue({ challenge: 'c' });
    lib.generateAuthenticationOptions.mockResolvedValue({ challenge: 'c' });
    await webauthn.registrationOptions({ id: 'o', email: 'a@b.test', displayName: 'A B' }, []);
    await webauthn.authenticationOptions([]);
    expect(lib.generateRegistrationOptions.mock.calls[0]?.[0]).toMatchObject({
      attestationType: 'none',
      authenticatorSelection: { userVerification: 'required' },
    });
    expect(lib.generateAuthenticationOptions.mock.calls[0]?.[0]).toMatchObject({
      userVerification: 'required',
    });
  });

  it('refuse une vérification d’enrôlement non vérifiée ou en erreur', async () => {
    lib.verifyRegistrationResponse.mockResolvedValueOnce({ verified: false });
    expect(await webauthn.verifyRegistration({} as never, 'c')).toBeNull();
    lib.verifyRegistrationResponse.mockRejectedValueOnce(new Error('x'));
    expect(await webauthn.verifyRegistration({} as never, 'c')).toBeNull();
    expect(lib.verifyRegistrationResponse.mock.calls[0]?.[0]).toMatchObject({
      requireUserVerification: true,
    });
  });

  it('accepte un enrôlement sans transports déclarés', async () => {
    lib.verifyRegistrationResponse.mockResolvedValueOnce({
      verified: true,
      registrationInfo: {
        credential: { id: 'abc', publicKey: new Uint8Array(1), counter: 0 },
        credentialDeviceType: 'singleDevice',
        credentialBackedUp: false,
      },
    });
    expect(await webauthn.verifyRegistration({} as never, 'c')).toMatchObject({
      credentialId: 'abc',
      transports: [],
    });
  });

  it('refuse une assertion non vérifiée ou en erreur, et renvoie le nouveau compteur sinon', async () => {
    lib.verifyAuthenticationResponse.mockResolvedValueOnce({ verified: false });
    expect(await webauthn.verifyAuthentication({} as never, 'c', cred)).toBeNull();
    lib.verifyAuthenticationResponse.mockRejectedValueOnce(new Error('x'));
    expect(await webauthn.verifyAuthentication({} as never, 'c', cred)).toBeNull();
    lib.verifyAuthenticationResponse.mockResolvedValueOnce({
      verified: true,
      authenticationInfo: { newCounter: 7 },
    });
    expect(await webauthn.verifyAuthentication({} as never, 'c', cred)).toBe(7);
    expect(lib.verifyAuthenticationResponse.mock.calls[2]?.[0]).toMatchObject({
      requireUserVerification: true,
      expectedRPID: 'localhost',
    });
  });
});
