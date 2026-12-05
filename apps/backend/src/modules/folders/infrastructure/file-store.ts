import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { AppError } from '../../../shared/errors.js';
import type { Keyring } from '../../../shared/keyring.js';

/**
 * Format d'un fichier interne : « RLF1 » | préfixe de nonce (8 octets) | blocs.
 * Chaque bloc clair (64 Kio, le dernier peut être plus court) est chiffré en AES-256-GCM avec un nonce
 * préfixe|index et un AAD identifiant|index|dernier : réordonnancement, troncature et échange de fichiers
 * sont détectés, et un accès par plage (Range) ne déchiffre que les blocs nécessaires.
 * Clé propre à chaque fichier dérivée de la clé principale (hors base de données).
 */
export const BLOCK = 64 * 1024;
const MAGIC = Buffer.from('RLF1');
const HEADER = MAGIC.length + 8;
const TAG = 16;
const ID = /^[0-9a-f-]{36}$/;

export interface StoredFile {
  size: number;
  sha256: string;
  /** Premiers octets en clair (détection de signature). */
  head: Buffer;
}

function nonce(prefix: Buffer, index: number): Buffer {
  const n = Buffer.alloc(12);
  prefix.copy(n, 0);
  n.writeUInt32BE(index, 8);
  return n;
}

const aad = (id: string, index: number, final: boolean) =>
  Buffer.from(`${id}:${index}:${final ? 1 : 0}`);

export class FileStore {
  constructor(
    private readonly dir: string,
    private readonly keyring: Keyring,
  ) {}

  /** Le chemin dérive uniquement d'un identifiant interne (UUID) : aucune entrée utilisateur dans le chemin. */
  private path(id: string, part = false): string {
    if (!ID.test(id)) throw new Error('Identifiant de fichier invalide.');
    return join(this.dir, `${id}.${part ? 'part' : 'enc'}`);
  }

  async write(id: string, source: AsyncIterable<Buffer>, maxBytes: number): Promise<StoredFile> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = this.path(id, true);
    const key = this.keyring.fileKey(id);
    const prefix = randomBytes(8);
    const out = createWriteStream(tmp, { mode: 0o600 });
    const hash = createHash('sha256');
    let size = 0;
    let index = 0;
    let pending = Buffer.alloc(0);
    let head = Buffer.alloc(0);
    const put = async (final: boolean, chunk: Buffer): Promise<void> => {
      const c = createCipheriv('aes-256-gcm', key, nonce(prefix, index));
      c.setAAD(aad(id, index, final));
      const enc = Buffer.concat([c.update(chunk), c.final(), c.getAuthTag()]);
      index += 1;
      if (!out.write(enc)) await new Promise<void>((r) => out.once('drain', r));
    };
    try {
      out.write(Buffer.concat([MAGIC, prefix]));
      for await (const part of source) {
        size += part.length;
        if (size > maxBytes) throw new AppError(413, 'file_too_large', 'Fichier trop volumineux.');
        hash.update(part);
        if (head.length < 16) head = Buffer.concat([head, part]).subarray(0, 16);
        pending = Buffer.concat([pending, part]);
        while (pending.length > BLOCK) {
          await put(false, pending.subarray(0, BLOCK));
          pending = pending.subarray(BLOCK);
        }
      }
      await put(true, pending);
      out.end();
      await finished(out);
      await rename(tmp, this.path(id));
    } catch (e) {
      // Attendre la fermeture réelle du descripteur avant de supprimer, sinon le fichier peut renaître.
      if (!out.closed) {
        const closed = once(out, 'close');
        out.destroy();
        await closed;
      }
      await rm(tmp, { force: true });
      throw e;
    }
    return { size, sha256: hash.digest('hex'), head };
  }

  /** Lit l'intervalle [start, end] (inclus) du contenu clair ; chaque bloc est authentifié avant envoi. */
  read(id: string, size: number, start = 0, end = size - 1): Readable {
    const key = this.keyring.fileKey(id);
    const file = this.path(id);
    const blocks = Math.max(1, Math.ceil(size / BLOCK));
    async function* generate(): AsyncGenerator<Buffer> {
      if (size === 0 || end < start) return;
      const first = Math.floor(start / BLOCK);
      const last = Math.floor(end / BLOCK);
      const header = Buffer.alloc(HEADER);
      const fh = await open(file, 'r');
      let got: number;
      try {
        got = (await fh.read(header, 0, HEADER, 0)).bytesRead;
      } finally {
        await fh.close();
      }
      if (got !== HEADER || !header.subarray(0, MAGIC.length).equals(MAGIC)) {
        throw new Error('Fichier interne corrompu.');
      }
      const prefix = header.subarray(MAGIC.length);
      const from = HEADER + first * (BLOCK + TAG);
      const to = HEADER + (last + 1) * (BLOCK + TAG) - 1;
      let buffered = Buffer.alloc(0);
      let index = first;
      const stream = createReadStream(file, { start: from, end: to });
      for await (const chunk of stream) {
        buffered = Buffer.concat([buffered, chunk as Buffer]);
        for (;;) {
          const finalBlock = index === blocks - 1;
          const need = finalBlock ? size - index * BLOCK + TAG : BLOCK + TAG;
          if (buffered.length < need) break;
          const enc = buffered.subarray(0, need);
          buffered = buffered.subarray(need);
          const d = createDecipheriv('aes-256-gcm', key, nonce(prefix, index));
          d.setAAD(aad(id, index, finalBlock));
          d.setAuthTag(enc.subarray(need - TAG));
          const plain = Buffer.concat([d.update(enc.subarray(0, need - TAG)), d.final()]);
          const base = index * BLOCK;
          yield plain.subarray(Math.max(start - base, 0), Math.min(end - base + 1, plain.length));
          index += 1;
          if (index > last) return;
        }
      }
      // Le flux s'est terminé avant le dernier bloc attendu (le retour anticipé couvre le cas nominal).
      throw new Error('Fichier interne tronqué.');
    }
    return Readable.from(generate());
  }

  async remove(id: string): Promise<void> {
    await rm(this.path(id), { force: true });
  }
}
