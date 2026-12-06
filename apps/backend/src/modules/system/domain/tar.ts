import { createReadStream } from 'node:fs';

/**
 * Conteneur tar (ustar) minimal : lecture et écriture de fichiers réguliers uniquement. Format ouvert, extractible
 * avec n'importe quel `tar` après déchiffrement. La lecture est stricte : seuls des noms attendus sont acceptés,
 * jamais de chemin absolu, de `..`, de lien ni de répertoire (aucune écriture hors du répertoire de restauration).
 */
const BLOCK = 512;
export const MAX_ENTRY_BYTES = 8 * 1024 ** 3 - 1; // limite du champ de taille octal de ustar (11 chiffres)

export const ENTRY_NAME = /^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,80}\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,90}$/;

export type TarSource =
  { name: string; data: Buffer } | { name: string; path: string; size: number };

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, '0') + '\0';
}

export function header(name: string, size: number, mtime: Date): Buffer {
  if (!ENTRY_NAME.test(name) || name.length > 100) throw new Error(`Nom d'entrée refusé : ${name}`);
  if (!Number.isInteger(size) || size < 0 || size > MAX_ENTRY_BYTES) {
    throw new Error('Taille d’entrée invalide.');
  }
  const h = Buffer.alloc(BLOCK, 0);
  h.write(name, 0, 'utf8');
  h.write(octal(0o600, 8), 100, 'ascii');
  h.write(octal(0, 8), 108, 'ascii');
  h.write(octal(0, 8), 116, 'ascii');
  h.write(octal(size, 12), 124, 'ascii');
  h.write(octal(Math.floor(mtime.getTime() / 1000), 12), 136, 'ascii');
  h.write('        ', 148, 'ascii'); // somme de contrôle : huit espaces pendant le calcul
  h.write('0', 156, 'ascii'); // fichier régulier
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return h;
}

const pad = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK, 0);

/** Produit l'archive tar d'une liste d'entrées (les fichiers sont lus en flux). */
export async function* writeTar(entries: TarSource[], mtime: Date): AsyncGenerator<Buffer> {
  for (const e of entries) {
    const size = 'data' in e ? e.data.length : e.size;
    yield header(e.name, size, mtime);
    if ('data' in e) yield e.data;
    else {
      let sent = 0;
      for await (const chunk of createReadStream(e.path)) {
        sent += (chunk as Buffer).length;
        yield chunk as Buffer;
      }
      if (sent !== size) throw new Error(`Fichier modifié pendant la lecture : ${e.name}`);
    }
    yield pad(size);
  }
  yield Buffer.alloc(BLOCK * 2, 0);
}

export interface TarHandler {
  /** Début d'une entrée ; retourne faux pour la refuser (l'archive est alors rejetée). */
  begin(name: string, size: number): Promise<void>;
  data(chunk: Buffer): Promise<void>;
  end(): Promise<void>;
}

/** Lit un flux tar entièrement ; lève une erreur au premier défaut (en-tête, somme, nom, troncature). */
export async function readTar(
  source: AsyncIterable<Buffer>,
  handler: TarHandler,
  maxEntries = 100_000,
): Promise<number> {
  let buf: Buffer = Buffer.alloc(0);
  let remaining = 0;
  let padding = 0;
  let entries = 0;
  let finished = false;
  const names = new Set<string>();

  for await (const chunk of source) {
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    for (;;) {
      if (finished) {
        buf = Buffer.alloc(0);
        break;
      }
      if (remaining > 0) {
        if (buf.length === 0) break;
        const take = Math.min(remaining, buf.length);
        await handler.data(buf.subarray(0, take));
        buf = buf.subarray(take);
        remaining -= take;
        if (remaining === 0) await handler.end();
        continue;
      }
      if (padding > 0) {
        const skip = Math.min(padding, buf.length);
        buf = buf.subarray(skip);
        padding -= skip;
        if (padding > 0) break;
        continue;
      }
      if (buf.length < BLOCK) break;
      const h = buf.subarray(0, BLOCK);
      buf = buf.subarray(BLOCK);
      if (h.every((b) => b === 0)) {
        finished = true;
        continue;
      }
      const name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
      const type = String.fromCharCode(h[156]!);
      const stored = Number.parseInt(h.subarray(148, 154).toString('ascii'), 8);
      let sum = 0;
      for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i]!;
      if (!Number.isFinite(stored) || stored !== sum) throw new Error('En-tête tar corrompu.');
      if (type !== '0' && type !== '\0') throw new Error(`Type d'entrée refusé : ${name}`);
      if (!ENTRY_NAME.test(name)) throw new Error(`Nom d'entrée refusé : ${name}`);
      if (names.has(name)) throw new Error(`Entrée en double : ${name}`);
      names.add(name);
      const sizeText = h.subarray(124, 135).toString('ascii');
      const size = /^[0-7]{11}$/.test(sizeText) ? Number.parseInt(sizeText, 8) : NaN;
      if (!Number.isFinite(size) || size > MAX_ENTRY_BYTES) throw new Error('Taille tar invalide.');
      if (++entries > maxEntries) throw new Error('Trop d’entrées.');
      await handler.begin(name, size);
      remaining = size;
      padding = (BLOCK - (size % BLOCK)) % BLOCK;
      if (size === 0) await handler.end();
    }
  }
  if (!finished || remaining > 0) throw new Error('Archive tar tronquée.');
  return entries;
}
