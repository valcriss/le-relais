import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers';

export interface Tweaks {
  /** Bit « user verified » (par défaut vrai). */
  uv?: boolean;
  up?: boolean;
  origin?: string;
  rpId?: string;
  challenge?: string;
  counter?: number;
  /** Signer avec une autre clé (assertion forgée). */
  forgeSignature?: boolean;
  /** Réponse sans liste de transports (certains navigateurs l'omettent). */
  noTransports?: boolean;
}

const b64 = (b: Uint8Array) => isoBase64URL.fromBuffer(b as Uint8Array<ArrayBuffer>);
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest();

/** Authentificateur logiciel (ES256, attestation « none ») pour les tests : aucune clé réelle. */
export class VirtualAuthenticator {
  readonly credentialId = randomBytes(32);
  private readonly keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  private readonly otherKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  signCount = 0;

  constructor(
    private readonly rpId: string,
    private readonly origin: string,
  ) {}

  private flags(t: Tweaks, attested: boolean): number {
    return (t.up === false ? 0 : 0x01) | (t.uv === false ? 0 : 0x04) | (attested ? 0x40 : 0);
  }

  private header(t: Tweaks, attested: boolean): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(t.counter ?? this.signCount);
    return Buffer.concat([
      sha256(Buffer.from(t.rpId ?? this.rpId)),
      Buffer.from([this.flags(t, attested)]),
      counter,
    ]);
  }

  private clientData(type: string, options: { challenge: string }, t: Tweaks): Buffer {
    return Buffer.from(
      JSON.stringify({
        type,
        challenge: t.challenge ?? options.challenge,
        origin: t.origin ?? this.origin,
        crossOrigin: false,
      }),
    );
  }

  create(options: { challenge: string }, t: Tweaks = {}): Record<string, unknown> {
    const jwk = this.keys.publicKey.export({ format: 'jwk' });
    const cose = new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x as string, 'base64url')],
      [-3, Buffer.from(jwk.y as string, 'base64url')],
    ]);
    const idLen = Buffer.alloc(2);
    idLen.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([
      this.header(t, true),
      Buffer.alloc(16), // AAGUID nul : authentificateur anonyme
      idLen,
      this.credentialId,
      isoCBOR.encode(cose),
    ]);
    const attestation = isoCBOR.encode(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData],
      ]) as unknown as Parameters<typeof isoCBOR.encode>[0],
    );
    return {
      id: b64(this.credentialId),
      rawId: b64(this.credentialId),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(this.clientData('webauthn.create', options, t)),
        attestationObject: b64(attestation),
        ...(t.noTransports ? {} : { transports: ['internal'] }),
      },
    };
  }

  get(options: { challenge: string }, t: Tweaks = {}): Record<string, unknown> {
    this.signCount += 1;
    const clientData = this.clientData('webauthn.get', options, t);
    const authData = this.header({ ...t, counter: t.counter ?? this.signCount }, false);
    const signer = createSign('SHA256');
    signer.update(Buffer.concat([authData, sha256(clientData)]));
    const signature = signer.sign(
      t.forgeSignature ? this.otherKeys.privateKey : this.keys.privateKey,
    );
    return {
      id: b64(this.credentialId),
      rawId: b64(this.credentialId),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(clientData),
        authenticatorData: b64(authData),
        signature: b64(signature),
      },
    };
  }
}
