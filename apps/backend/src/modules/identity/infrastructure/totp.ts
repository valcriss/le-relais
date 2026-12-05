import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';
import { POLICIES } from '../domain/policies.js';

function totp(secretBase32: string, label: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: 'Le Relais',
    label,
    algorithm: 'SHA1', // compatibilité maximale des applications d'authentification
    digits: 6,
    period: POLICIES.totpPeriodS,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

export function newTotpSecret(): string {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

export function totpUri(secretBase32: string, label: string): string {
  return totp(secretBase32, label).toString();
}

export function totpQrSvg(uri: string): Promise<string> {
  return QRCode.toString(uri, { type: 'svg', margin: 1 });
}

/** Retourne le pas de temps (compteur) valide pour ce code, ou null. */
export function verifyTotp(secretBase32: string, code: string, at: Date): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const delta = totp(secretBase32, 'x').validate({
    token: code,
    timestamp: at.getTime(),
    window: POLICIES.totpWindow,
  });
  if (delta === null) return null;
  return Math.floor(at.getTime() / 1000 / POLICIES.totpPeriodS) + delta;
}

export function totpCodeAt(secretBase32: string, at: Date): string {
  return totp(secretBase32, 'x').generate({ timestamp: at.getTime() });
}
