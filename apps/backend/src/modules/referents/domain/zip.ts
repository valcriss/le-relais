import { crc32 } from 'node:zlib';

export interface ZipEntry {
  /** Chemin relatif assaini (jamais absolu, jamais de « .. »). */
  name: string;
  data: Buffer;
}

const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};

/** Nom d'entrée sûr : segments assainis, pas de remontée de répertoire. */
export function safeName(path: string): string {
  const parts = path
    .split(/[\\/]+/)
    .map((p) =>
      [...p]
        .map((ch) => (ch.charCodeAt(0) < 32 || '<>:"|?*'.includes(ch) ? '_' : ch))
        .join('')
        .trim(),
    )
    .filter((p) => p !== '' && p !== '.' && p !== '..');
  return parts.length > 0 ? parts.join('/') : 'fichier';
}

/** Archive ZIP « stockée » (sans compression), UTF-8, sans dépendance. Limites ZIP classique (4 Gio, 65 535 entrées). */
export function buildZip(entries: ZipEntry[], at: Date): Buffer {
  if (entries.length > 65_535) throw new Error('zip_too_many_entries');
  const dosTime = (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1);
  const dosDate =
    (Math.max(at.getUTCFullYear() - 1980, 0) << 9) |
    ((at.getUTCMonth() + 1) << 5) |
    at.getUTCDate();
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(safeName(e.name), 'utf8');
    const crc = crc32(e.data);
    const flags = u16(0x0800); // noms en UTF-8
    const local = Buffer.concat([
      u32(0x04034b50),
      u16(20),
      flags,
      u16(0),
      u16(dosTime),
      u16(dosDate),
      u32(crc),
      u32(e.data.length),
      u32(e.data.length),
      u16(name.length),
      u16(0),
      name,
    ]);
    central.push(
      Buffer.concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        flags,
        u16(0),
        u16(dosTime),
        u16(dosDate),
        u32(crc),
        u32(e.data.length),
        u32(e.data.length),
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        name,
      ]),
    );
    parts.push(local, e.data);
    offset += local.length + e.data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(dir.length),
    u32(offset),
    u16(0),
  ]);
  return Buffer.concat([...parts, dir, end]);
}
