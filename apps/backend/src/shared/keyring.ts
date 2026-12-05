import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { readFileSync } from 'node:fs';

const VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Clé principale hors base de données (fichier secret). Sous-clés dérivées par HKDF-SHA256.
 * Chiffrement AES-256-GCM (primitives Node.js, aucune crypto maison). Format d'un secret scellé :
 * base64url( version(1 octet) | nonce(12) | chiffré | tag(16) ), contexte lié en AAD.
 */
export class Keyring {
  constructor(private readonly master: Buffer) {
    if (master.length !== 32) throw new Error('La clé principale doit faire 32 octets.');
  }

  private derive(label: string): Buffer {
    return Buffer.from(hkdfSync('sha256', this.master, 'relais/v1', label, 32));
  }

  seal(plain: string, context: string): string {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.derive('seal'), nonce);
    cipher.setAAD(Buffer.from(context));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from([VERSION]), nonce, body, cipher.getAuthTag()]).toString(
      'base64url',
    );
  }

  open(sealed: string, context: string): string {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length < 1 + NONCE_BYTES + TAG_BYTES || raw[0] !== VERSION) {
      throw new Error('Secret scellé invalide.');
    }
    const nonce = raw.subarray(1, 1 + NONCE_BYTES);
    const tag = raw.subarray(raw.length - TAG_BYTES);
    const body = raw.subarray(1 + NONCE_BYTES, raw.length - TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', this.derive('seal'), nonce);
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  }

  /** Clé propre à un fichier (HKDF, sel = identifiant) : un fichier compromis ne révèle pas les autres. */
  fileKey(fileId: string): Buffer {
    return Buffer.from(hkdfSync('sha256', this.master, `relais/v1/file/${fileId}`, 'file', 32));
  }

  /** Empreinte à clé (HMAC-SHA256) de jetons aléatoires à forte entropie : stockage sans le jeton. */
  hash(purpose: string, value: string): string {
    return createHmac('sha256', this.derive(`hash:${purpose}`))
      .update(value)
      .digest('hex');
  }
}

export function loadKeyring(file: string): Keyring {
  return new Keyring(Buffer.from(readFileSync(file, 'utf8').trim(), 'base64'));
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
