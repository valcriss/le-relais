import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { open, SEAL_BLOCK, seal, SealError } from './seal.js';

const KEY = Buffer.alloc(32, 9);
const collect = async (g: AsyncIterable<Buffer>) => {
  const parts: Buffer[] = [];
  for await (const c of g) parts.push(c);
  return Buffer.concat(parts);
};
const stream = (b: Buffer, n = 4096) =>
  Readable.from(
    Array.from({ length: Math.max(1, Math.ceil(b.length / n)) }, (_, i) =>
      b.subarray(i * n, (i + 1) * n),
    ),
  );

describe('seal / open', () => {
  it.each([0, 1, SEAL_BLOCK - 1, SEAL_BLOCK, SEAL_BLOCK + 1, 3 * SEAL_BLOCK, 3 * SEAL_BLOCK + 17])(
    'aller-retour de %i octets',
    async (n) => {
      const plain = randomBytes(n);
      const sealed = await collect(seal(KEY, stream(plain, 70_000)));
      for (const cut of [1, 17, 65_552, 1_000_000]) {
        expect(await collect(open(KEY, stream(sealed, cut)))).toEqual(plain);
      }
    },
  );

  it('ne produit jamais le clair dans le flux chiffré et varie à chaque fois', async () => {
    const plain = Buffer.from('contenu confidentiel '.repeat(100));
    const a = await collect(seal(KEY, stream(plain)));
    const b = await collect(seal(KEY, stream(plain)));
    expect(a.includes(Buffer.from('confidentiel'))).toBe(false);
    expect(a.equals(b)).toBe(false);
  });

  it('refuse une mauvaise clé, un bit altéré, une troncature, un ajout et un réordonnancement', async () => {
    const plain = randomBytes(3 * SEAL_BLOCK + 5);
    const sealed = await collect(seal(KEY, stream(plain)));
    const fail = (b: Buffer, key = KEY) => collect(open(key, stream(b)));
    await expect(fail(sealed, Buffer.alloc(32, 1))).rejects.toMatchObject({
      code: 'bad_key_or_corrupt',
    });
    const flipped = Buffer.from(sealed);
    flipped[100] = flipped[100]! ^ 1;
    await expect(fail(flipped)).rejects.toBeInstanceOf(SealError);
    const wire = SEAL_BLOCK + 16;
    await expect(fail(sealed.subarray(0, 12 + wire * 2))).rejects.toBeInstanceOf(SealError); // dernier bloc absent
    await expect(fail(sealed.subarray(0, sealed.length - 1))).rejects.toBeInstanceOf(SealError);
    await expect(fail(Buffer.concat([sealed, Buffer.alloc(40, 3)]))).rejects.toBeInstanceOf(
      SealError,
    );
    const swapped = Buffer.concat([
      sealed.subarray(0, 12),
      sealed.subarray(12 + wire, 12 + 2 * wire),
      sealed.subarray(12, 12 + wire),
      sealed.subarray(12 + 2 * wire),
    ]);
    await expect(fail(swapped)).rejects.toBeInstanceOf(SealError);
  });

  it('refuse un format inconnu, un flux vide ou trop court, et une clé de mauvaise taille', async () => {
    await expect(
      collect(open(KEY, stream(Buffer.from('PAS-UNE-SAUVEGARDE')))),
    ).rejects.toMatchObject({
      code: 'bad_format',
    });
    await expect(collect(open(KEY, Readable.from([])))).rejects.toMatchObject({
      code: 'bad_format',
    });
    await expect(collect(open(KEY, stream(Buffer.from('RLB1'))))).rejects.toMatchObject({
      code: 'bad_format',
    });
    await expect(
      collect(
        open(KEY, stream(Buffer.concat([Buffer.from('RLB1'), Buffer.alloc(8), Buffer.alloc(3)]))),
      ),
    ).rejects.toMatchObject({
      code: 'bad_key_or_corrupt',
    });
    await expect(collect(seal(Buffer.alloc(8), stream(Buffer.alloc(1))))).rejects.toThrow(
      /32 octets/,
    );
    await expect(collect(open(Buffer.alloc(8), stream(Buffer.alloc(1))))).rejects.toThrow(
      /32 octets/,
    );
  });

  it('SealError porte un message explicite', () => {
    expect(new SealError('bad_format').message).toMatch(/inconnu/);
    expect(new SealError('bad_key_or_corrupt').message).toMatch(/Clé incorrecte/);
  });
});
