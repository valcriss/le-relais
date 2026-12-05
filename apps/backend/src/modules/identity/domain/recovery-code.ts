import { randomInt } from 'node:crypto';

// Alphabet sans caractères ambigus (0/O, 1/I/L) : saisie fiable depuis un support imprimé.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** 16 caractères (~79 bits) groupés par 4 : XXXX-XXXX-XXXX-XXXX. */
export function generateRecoveryCode(): string {
  const chars = Array.from({ length: 16 }, () => ALPHABET[randomInt(ALPHABET.length)]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
}

export function normalizeRecoveryCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}
