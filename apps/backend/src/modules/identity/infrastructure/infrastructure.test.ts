import { describe, expect, it } from 'vitest';
import { argon2Hasher } from './password-hasher.js';
import { newTotpSecret, totpCodeAt, totpQrSvg, totpUri, verifyTotp } from './totp.js';

describe('Argon2id', () => {
  it('vérifie un mot de passe et refuse les autres', async () => {
    const h = await argon2Hasher.hash('motdepasse-solide');
    expect(h).toMatch(/^\$argon2id\$/);
    expect(await argon2Hasher.verify(h, 'motdepasse-solide')).toBe(true);
    expect(await argon2Hasher.verify(h, 'autre')).toBe(false);
  });

  it('retourne false (sans lever) pour une empreinte invalide', async () => {
    expect(await argon2Hasher.verify('pas-une-empreinte', 'x')).toBe(false);
  });
});

describe('TOTP', () => {
  const secret = newTotpSecret();
  const t = new Date('2026-12-05T10:00:10.000Z');

  it('valide le code courant et retourne son pas de temps', () => {
    const code = totpCodeAt(secret, t);
    expect(verifyTotp(secret, code, t)).toBe(Math.floor(t.getTime() / 30_000));
  });

  it('tolère une fenêtre de ±1 pas, pas davantage', () => {
    const code = totpCodeAt(secret, t);
    expect(verifyTotp(secret, code, new Date(t.getTime() + 30_000))).not.toBeNull();
    expect(verifyTotp(secret, code, new Date(t.getTime() + 90_000))).toBeNull();
  });

  it('refuse un code mal formé ou faux', () => {
    expect(verifyTotp(secret, '12ab56', t)).toBeNull();
    expect(verifyTotp(secret, '12345', t)).toBeNull();
    const wrong = totpCodeAt(secret, t) === '000000' ? '000001' : '000000';
    expect(verifyTotp(secret, wrong, t)).toBeNull();
  });

  it('génère un URI otpauth et un QR SVG', async () => {
    const uri = totpUri(secret, 'moi@exemple.test');
    expect(uri).toMatch(/^otpauth:\/\/totp\/Le%20Relais:/);
    expect(await totpQrSvg(uri)).toContain('<svg');
  });
});
