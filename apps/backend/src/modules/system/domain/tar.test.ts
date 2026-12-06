import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { header, readTar, type TarHandler, writeTar } from './tar.js';

const WHEN = new Date('2026-12-06T10:00:00Z');

async function collect(gen: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of gen) parts.push(c);
  return Buffer.concat(parts);
}

function sink() {
  const files = new Map<string, Buffer>();
  let current = '';
  const handler: TarHandler = {
    async begin(name) {
      current = name;
      files.set(name, Buffer.alloc(0));
    },
    async data(c) {
      files.set(current, Buffer.concat([files.get(current)!, c]));
    },
    async end() {},
  };
  return { files, handler };
}

const split = (b: Buffer, n: number) =>
  Readable.from(
    Array.from({ length: Math.ceil(b.length / n) }, (_, i) => b.subarray(i * n, (i + 1) * n)),
  );

describe('tar', () => {
  it('écrit puis relit des entrées (mémoire, fichier, vides, tailles non alignées) quel que soit le découpage', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'relais-tar-'));
    try {
      await writeFile(join(dir, 'a.bin'), Buffer.alloc(1300, 7));
      const tar = await collect(
        writeTar(
          [
            { name: 'manifest.json', data: Buffer.from('{"a":1}') },
            { name: 'storage/a.enc', path: join(dir, 'a.bin'), size: 1300 },
            { name: 'vide.txt', data: Buffer.alloc(0) },
          ],
          WHEN,
        ),
      );
      expect(tar.length % 512).toBe(0);
      for (const n of [1, 100, 512, 513, 100_000]) {
        const { files, handler } = sink();
        expect(await readTar(split(tar, n), handler)).toBe(3);
        expect(files.get('manifest.json')!.toString()).toBe('{"a":1}');
        expect(files.get('storage/a.enc')).toEqual(Buffer.alloc(1300, 7));
        expect(files.get('vide.txt')!.length).toBe(0);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuse un fichier modifié pendant la lecture', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'relais-tar-'));
    try {
      await writeFile(join(dir, 'a.bin'), Buffer.alloc(10));
      await expect(
        collect(writeTar([{ name: 'a.bin', path: join(dir, 'a.bin'), size: 99 }], WHEN)),
      ).rejects.toThrow(/modifié/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(['../x', '/abs', 'a\\b', '', 'a/b/c', '.cache', 'x'.repeat(101), 'a b'])(
    'refuse le nom d’entrée %j à l’écriture',
    (name) => expect(() => header(name, 1, WHEN)).toThrow(),
  );

  it('refuse une taille invalide à l’écriture', () => {
    expect(() => header('a', -1, WHEN)).toThrow(/Taille/);
    expect(() => header('a', 1.5, WHEN)).toThrow(/Taille/);
    expect(() => header('a', 9 * 1024 ** 3, WHEN)).toThrow(/Taille/);
  });

  describe('lecture stricte', () => {
    const good = () => collect(writeTar([{ name: 'a.txt', data: Buffer.from('xyz') }], WHEN));
    const run = (b: Buffer) => readTar(Readable.from([b]), sink().handler);

    it('rejette une archive tronquée ou sans fin', async () => {
      const t = await good();
      await expect(run(t.subarray(0, t.length - 1024))).rejects.toThrow(/tronquée/);
      await expect(run(t.subarray(0, 600))).rejects.toThrow(/tronquée/);
      await expect(run(Buffer.alloc(0))).rejects.toThrow(/tronquée/);
    });

    it('rejette un en-tête altéré (somme de contrôle)', async () => {
      const t = await good();
      t[3] = t[3]! ^ 1;
      await expect(run(t)).rejects.toThrow(/corrompu/);
    });

    it('rejette un lien, un répertoire ou un nom dangereux même avec une somme valide', async () => {
      const forged = (patch: (h: Buffer) => void) => {
        const h = header('a.txt', 0, WHEN);
        patch(h);
        h.write('        ', 148, 'ascii');
        let sum = 0;
        for (const b of h) sum += b;
        h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
        return Buffer.concat([h, Buffer.alloc(1024)]);
      };
      await expect(run(forged((h) => h.write('2', 156, 'ascii')))).rejects.toThrow(/Type/);
      await expect(run(forged((h) => h.write('5', 156, 'ascii')))).rejects.toThrow(/Type/);
      await expect(run(forged((h) => h.write('../evil\0', 0, 'ascii')))).rejects.toThrow(/Nom/);
      await expect(run(forged((h) => h.write('/etc/passwd\0', 0, 'ascii')))).rejects.toThrow(/Nom/);
      await expect(run(forged((h) => h.write('zzzzzzzzzzz\0', 124, 'ascii')))).rejects.toThrow(
        /Taille/,
      );
    });

    it('rejette un doublon et un nombre d’entrées excessif', async () => {
      const dup = await collect(
        writeTar(
          [
            { name: 'a', data: Buffer.from('1') },
            { name: 'a', data: Buffer.from('2') },
          ],
          WHEN,
        ),
      );
      await expect(run(dup)).rejects.toThrow(/double/);
      const two = await collect(
        writeTar(
          [
            { name: 'a', data: Buffer.from('1') },
            { name: 'b', data: Buffer.from('2') },
          ],
          WHEN,
        ),
      );
      await expect(readTar(Readable.from([two]), sink().handler, 1)).rejects.toThrow(/Trop/);
    });

    it('ignore les octets après le marqueur de fin', async () => {
      const t = await good();
      expect(
        await readTar(Readable.from([Buffer.concat([t, Buffer.alloc(2048, 1)])]), sink().handler),
      ).toBe(1);
    });
  });
});
