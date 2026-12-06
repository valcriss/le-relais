import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Chiffrement d'une sauvegarde : « RLB1 » | préfixe de nonce (8 octets) | blocs.
 * Chaque bloc clair (64 Kio, le dernier peut être plus court ou vide) est chiffré en AES-256-GCM avec un nonce
 * préfixe|index et un AAD index|dernier : réordonnancement, troncature et ajout sont détectés. La clé (32 octets)
 * est indépendante de la clé principale : elle ne figure jamais dans la sauvegarde.
 */
export const SEAL_BLOCK = 64 * 1024;
const MAGIC = Buffer.from('RLB1');
const HEADER = MAGIC.length + 8;
const TAG = 16;

export class SealError extends Error {
  constructor(readonly code: 'bad_format' | 'bad_key_or_corrupt') {
    super(
      code === 'bad_format'
        ? 'Format de sauvegarde inconnu.'
        : 'Clé incorrecte ou sauvegarde altérée.',
    );
  }
}

const nonce = (prefix: Buffer, index: number) => {
  const n = Buffer.alloc(12);
  prefix.copy(n, 0);
  n.writeUInt32BE(index, 8);
  return n;
};
const aad = (index: number, final: boolean) => Buffer.from(`rlb1:${index}:${final ? 1 : 0}`);

/** Découpe un flux en blocs de taille fixe en signalant le dernier (jamais de bloc final vide sauf flux vide). */
async function* blocks(source: AsyncIterable<Buffer>, size: number) {
  let pending: Buffer = Buffer.alloc(0);
  let held: Buffer | null = null;
  for await (const chunk of source) {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    while (pending.length > size) {
      if (held) yield { data: held, final: false };
      held = pending.subarray(0, size);
      pending = pending.subarray(size);
    }
  }
  if (held) yield { data: held, final: false };
  yield { data: pending, final: true };
}

export async function* seal(key: Buffer, source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  if (key.length !== 32) throw new Error('La clé de sauvegarde doit faire 32 octets.');
  const prefix = randomBytes(8);
  yield Buffer.concat([MAGIC, prefix]);
  let index = 0;
  for await (const b of blocks(source, SEAL_BLOCK)) {
    const c = createCipheriv('aes-256-gcm', key, nonce(prefix, index));
    c.setAAD(aad(index, b.final));
    yield Buffer.concat([c.update(b.data), c.final(), c.getAuthTag()]);
    index++;
  }
}

export async function* open(key: Buffer, source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  if (key.length !== 32) throw new Error('La clé de sauvegarde doit faire 32 octets.');
  let head = Buffer.alloc(0);
  let prefix: Buffer | null = null;
  let index = 0;
  const wire = SEAL_BLOCK + TAG;
  const decrypt = (data: Buffer, final: boolean): Buffer => {
    if (data.length < TAG) throw new SealError('bad_key_or_corrupt');
    try {
      const d = createDecipheriv('aes-256-gcm', key, nonce(prefix!, index));
      d.setAAD(aad(index, final));
      d.setAuthTag(data.subarray(data.length - TAG));
      return Buffer.concat([d.update(data.subarray(0, data.length - TAG)), d.final()]);
    } catch {
      throw new SealError('bad_key_or_corrupt');
    }
  };
  const body = (async function* () {
    for await (const chunk of source) {
      if (prefix === null) {
        head = Buffer.concat([head, chunk]);
        if (head.length < HEADER) continue;
        if (!head.subarray(0, 4).equals(MAGIC)) throw new SealError('bad_format');
        prefix = head.subarray(4, HEADER);
        const rest = head.subarray(HEADER);
        head = Buffer.alloc(0);
        if (rest.length > 0) yield rest;
      } else yield chunk;
    }
    if (prefix === null) throw new SealError('bad_format');
  })();
  for await (const b of blocks(body, wire)) {
    const out = decrypt(b.data, b.final);
    index++;
    if (out.length > 0) yield out;
  }
}
