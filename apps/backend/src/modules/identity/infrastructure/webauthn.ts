import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type CredentialDeviceType,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';

export interface WebAuthnSettings {
  rpId: string;
  rpName: string;
  origin: string;
}

export interface StoredCredential {
  credentialId: string;
  publicKey: Uint8Array<ArrayBuffer>;
  counter: number;
  transports: string[];
}

export interface RegisteredCredential {
  credentialId: string;
  publicKey: Uint8Array<ArrayBuffer>;
  counter: number;
  transports: string[];
  deviceType: CredentialDeviceType;
  backedUp: boolean;
}

/** Enveloppe étroite de la bibliothèque WebAuthn : user verification toujours exigée, attestation « none ». */
export class WebAuthn {
  constructor(private readonly s: WebAuthnSettings) {}

  async registrationOptions(
    owner: { id: string; email: string; displayName: string },
    existing: { credentialId: string; transports: string[] }[],
  ) {
    return generateRegistrationOptions({
      rpName: this.s.rpName,
      rpID: this.s.rpId,
      userName: owner.email,
      userDisplayName: owner.displayName,
      userID: new TextEncoder().encode(owner.id),
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.credentialId, transports: c.transports })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    });
  }

  /** Retourne null pour toute réponse invalide (la cause n'est jamais exposée au client). */
  async verifyRegistration(
    response: RegistrationResponseJSON,
    challenge: string,
  ): Promise<RegisteredCredential | null> {
    try {
      const v = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.s.origin,
        expectedRPID: this.s.rpId,
        requireUserVerification: true,
      });
      if (!v.verified) return null;
      const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
      return {
        credentialId: credential.id,
        publicKey: credential.publicKey,
        counter: credential.counter,
        transports: credential.transports ?? [],
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
      };
    } catch {
      return null;
    }
  }

  async authenticationOptions(allow: { credentialId: string; transports: string[] }[]) {
    return generateAuthenticationOptions({
      rpID: this.s.rpId,
      userVerification: 'required',
      allowCredentials: allow.map((c) => ({ id: c.credentialId, transports: c.transports })),
    });
  }

  /** Retourne le nouveau compteur, ou null si la signature, le défi, l'origine ou la UV sont invalides. */
  async verifyAuthentication(
    response: AuthenticationResponseJSON,
    challenge: string,
    cred: StoredCredential,
  ): Promise<number | null> {
    try {
      const v = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.s.origin,
        expectedRPID: this.s.rpId,
        requireUserVerification: true,
        credential: {
          id: cred.credentialId,
          publicKey: cred.publicKey,
          counter: cred.counter,
          transports: cred.transports as never,
        },
      });
      return v.verified ? v.authenticationInfo.newCounter : null;
    } catch {
      return null;
    }
  }
}
