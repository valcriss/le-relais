import { PREVIEWABLE_MIME_TYPES } from '@relais/contracts';

const BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  txt: 'text/plain',
  md: 'text/markdown',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
};

const SIGNATURES: Record<string, (h: Buffer) => boolean> = {
  'application/pdf': (h) => h.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/png': (h) => h.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  'image/jpeg': (h) => h.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/gif': (h) => h.subarray(0, 4).toString('latin1') === 'GIF8',
  'image/webp': (h) =>
    h.subarray(0, 4).toString('latin1') === 'RIFF' &&
    h.subarray(8, 12).toString('latin1') === 'WEBP',
};

export const DEFAULT_MIME = 'application/octet-stream';

/**
 * Type déduit côté serveur (jamais du client) : l'extension doit être connue ET la signature des premiers
 * octets concorder pour les formats binaires courants ; sinon le fichier est servi en pièce jointe.
 */
export function detectMime(name: string, head: Buffer): string {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  const mime = BY_EXTENSION[ext];
  if (!mime) return DEFAULT_MIME;
  const check = SIGNATURES[mime];
  return check && !check(head) ? DEFAULT_MIME : mime;
}

/** Type d'après la seule extension (sources distantes : la signature est vérifiée par l'agent). */
export function mimeByExtension(name: string): string {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  return BY_EXTENSION[ext] ?? DEFAULT_MIME;
}

export const isPreviewable = (mime: string): boolean => PREVIEWABLE_MIME_TYPES.includes(mime);

// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u001f\u007f/\\]/g;

/** Nom de fichier sûr : sans séparateurs de chemin ni caractères de contrôle, longueur bornée. */
export function sanitizeFileName(raw: string): string | null {
  const cleaned = raw.replace(UNSAFE_CHARS, '').replace(/^\.+/, '').trim().slice(0, 200);
  return cleaned.length > 0 ? cleaned : null;
}

export type RangeResult =
  { kind: 'full' } | { kind: 'partial'; start: number; end: number } | { kind: 'invalid' };

/** Plage `bytes=a-b` unique (reprise de téléchargement) ; les plages multiples sont refusées. */
export function parseRange(header: string | undefined, size: number): RangeResult {
  if (header === undefined) return { kind: 'full' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '') || size === 0) return { kind: 'invalid' };
  let start: number;
  let end: number;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0) return { kind: 'invalid' };
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start >= size || start > end ? { kind: 'invalid' } : { kind: 'partial', start, end };
}
