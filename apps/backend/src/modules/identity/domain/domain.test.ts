import { describe, expect, it } from 'vitest';
import { checkPassword } from './password-policy.js';
import { generateRecoveryCode, normalizeRecoveryCode } from './recovery-code.js';

describe('politique de mot de passe', () => {
  it.each([
    ['court', 'trop court', 'au moins 12'],
    ['trop long', 'a'.repeat(129), 'dépasser 128'],
    ['espaces', ' '.repeat(12), 'vide'],
    ['email', 'Moi@Exemple.test', 'adresse e-mail'],
  ])('refuse %s', (_n, pwd, msg) => {
    expect(checkPassword(pwd, 'moi@exemple.test')).toContain(msg);
  });

  it('accepte un mot de passe valide', () => {
    expect(checkPassword('une phrase de passe correcte', 'moi@exemple.test')).toBeNull();
  });
});

describe('codes de récupération', () => {
  it('ont le format XXXX-XXXX-XXXX-XXXX sans caractères ambigus', () => {
    for (let i = 0; i < 50; i++) {
      expect(generateRecoveryCode()).toMatch(/^[A-HJKMNP-Z2-9]{4}(-[A-HJKMNP-Z2-9]{4}){3}$/);
    }
  });

  it('sont uniques', () => {
    expect(new Set(Array.from({ length: 200 }, generateRecoveryCode)).size).toBe(200);
  });

  it('se normalisent (casse, tirets, espaces)', () => {
    expect(normalizeRecoveryCode(' abcd-efgh ijkl-mnpq ')).toBe('ABCDEFGHIJKLMNPQ');
  });
});
