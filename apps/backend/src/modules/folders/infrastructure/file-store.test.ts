import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it } from 'vitest';
import { Keyring } from '../../../shared/keyring.js';
import { BLOCK, FileStore } from './file-store.js';

const keyring = new Keyring(Buffer.alloc(32, 3));
let dir: string;
let store: FileStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'relais-fs-'));
  store = new FileStore(dir, keyring);
});

const source = (b: Buffer, chunk = 7000) =>
  Readable.from(
    (function* () {
      for (let i = 0; i < b.length; i += chunk) yield b.subarray(i, i + chunk);
    })(),
  ) as AsyncIterable<Buffer>;

const readAll = async (s: Readable) => Buffer.concat(await s.toArray());

describe('FileStore', () => {
  it.each([0, 1, 100, BLOCK - 1, BLOCK, BLOCK + 1, 3 * BLOCK, 3 * BLOCK + 17])(
    'chiffre et relit intégralement %i octets',
    async (size) => {
      const id = randomUUID();
      const data = randomBytes(size);
      const stored = await store.write(id, source(data), 10_000_000);
      expect(stored.size).toBe(size);
      expect(stored.sha256).toHaveLength(64);
      expect(await readAll(store.read(id, size))).toEqual(data);
    },
  );

  it('ne stocke jamais le clair sur disque', async () => {
    const id = randomUUID();
    const marker = Buffer.from('MOT-DE-PASSE-EN-CLAIR-'.repeat(50));
    await store.write(id, source(marker), 10_000);
    expect(readFileSync(join(dir, `${id}.enc`)).includes(marker.subarray(0, 20))).toBe(false);
    expect(await readdir(dir)).toEqual([`${id}.enc`]);
  });

  it('retourne les premiers octets pour la détection de signature', async () => {
    const stored = await store.write(randomUUID(), source(Buffer.from('%PDF-1.7 corps')), 1000);
    expect(stored.head.toString('latin1')).toBe('%PDF-1.7 corps'.slice(0, 16));
  });

  it('sert des plages (Range) à cheval sur plusieurs blocs', async () => {
    const id = randomUUID();
    const data = randomBytes(3 * BLOCK + 500);
    await store.write(id, source(data), 10_000_000);
    const ranges: [number, number][] = [
      [0, 0],
      [5, 20],
      [BLOCK - 3, BLOCK + 3],
      [BLOCK, 2 * BLOCK - 1],
      [2 * BLOCK + 10, data.length - 1],
      [data.length - 1, data.length - 1],
    ];
    for (const [s, e] of ranges) {
      expect(await readAll(store.read(id, data.length, s, e))).toEqual(data.subarray(s, e + 1));
    }
    expect(await readAll(store.read(id, data.length, 10, 5))).toEqual(Buffer.alloc(0));
  });

  it('détecte toute altération d’un bloc (authentification)', async () => {
    const id = randomUUID();
    const data = randomBytes(2 * BLOCK);
    await store.write(id, source(data), 10_000_000);
    const file = join(dir, `${id}.enc`);
    const raw = readFileSync(file);
    raw[40]! ^= 0xff;
    writeFileSync(file, raw);
    await expect(readAll(store.read(id, data.length))).rejects.toThrow();
  });

  it('détecte la troncature et l’échange de fichiers', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const data = randomBytes(2 * BLOCK + 10);
    await store.write(a, source(data), 10_000_000);
    await store.write(b, source(data), 10_000_000);
    const raw = readFileSync(join(dir, `${a}.enc`));
    writeFileSync(join(dir, `${a}.enc`), raw.subarray(0, raw.length - 40));
    await expect(readAll(store.read(a, data.length))).rejects.toThrow();
    writeFileSync(join(dir, `${a}.enc`), readFileSync(join(dir, `${b}.enc`)));
    await expect(readAll(store.read(a, data.length))).rejects.toThrow();
  });

  it('refuse un fichier dont l’en-tête est corrompu', async () => {
    const id = randomUUID();
    await store.write(id, source(Buffer.from('abc')), 100);
    writeFileSync(join(dir, `${id}.enc`), Buffer.from('XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX'));
    await expect(readAll(store.read(id, 3))).rejects.toThrow(/corrompu/);
    writeFileSync(join(dir, `${id}.enc`), Buffer.from('RL'));
    await expect(readAll(store.read(id, 3))).rejects.toThrow(/corrompu/);
  });

  it('une clé principale différente ne peut pas relire le fichier', async () => {
    const id = randomUUID();
    await store.write(id, source(Buffer.from('secret')), 100);
    const other = new FileStore(dir, new Keyring(Buffer.alloc(32, 4)));
    await expect(readAll(other.read(id, 6))).rejects.toThrow();
  });

  it('refuse un fichier trop volumineux et ne laisse aucun résidu', async () => {
    const id = randomUUID();
    await expect(store.write(id, source(randomBytes(500)), 100)).rejects.toMatchObject({
      status: 413,
    });
    expect(await readdir(dir)).toEqual([]);
  });

  it('nettoie aussi si la source échoue', async () => {
    const failing = (async function* () {
      yield Buffer.from('abc');
      throw new Error('coupure');
    })();
    await expect(store.write(randomUUID(), failing, 100)).rejects.toThrow('coupure');
    expect(await readdir(dir)).toEqual([]);
  });

  it('nettoie le fichier temporaire si la finalisation échoue (destination inutilisable)', async () => {
    const id = randomUUID();
    await mkdir(join(dir, `${id}.enc`, 'bloque'), { recursive: true });
    await expect(store.write(id, source(Buffer.from('abc')), 100)).rejects.toThrow();
    expect(await readdir(dir)).toEqual([`${id}.enc`]);
  });

  it('remove supprime le contenu et tolère l’absence', async () => {
    const id = randomUUID();
    await store.write(id, source(Buffer.from('x')), 100);
    await store.remove(id);
    await store.remove(id);
    expect(existsSync(join(dir, `${id}.enc`))).toBe(false);
  });

  it('refuse un identifiant qui ne serait pas un UUID (aucun chemin issu d’une entrée)', async () => {
    await expect(store.write('../evil', source(Buffer.from('x')), 100)).rejects.toThrow(/invalide/);
    expect(() => store.read('../../etc/passwd', 1)).toThrow(/invalide/);
    await expect(store.remove('a/b')).rejects.toThrow(/invalide/);
  });
});
