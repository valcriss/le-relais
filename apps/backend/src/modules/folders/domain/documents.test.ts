import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MIME,
  detectMime,
  isPreviewable,
  parseRange,
  sanitizeFileName,
} from './documents.js';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('detectMime', () => {
  it.each([
    ['a.pdf', Buffer.from('%PDF-1.4'), 'application/pdf'],
    ['a.PNG', png, 'image/png'],
    ['a.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'],
    ['a.jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'],
    ['a.gif', Buffer.from('GIF89a'), 'image/gif'],
    [
      'a.webp',
      Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]),
      'image/webp',
    ],
    ['notes.txt', Buffer.from('bonjour'), 'text/plain'],
    ['notes.md', Buffer.from('# t'), 'text/markdown'],
    ['a.mp4', Buffer.alloc(4), 'video/mp4'],
  ])('%s → %s', (name, head, mime) => {
    expect(detectMime(name, head)).toBe(mime);
  });

  it('retombe sur le type binaire si la signature ne concorde pas ou si l’extension est inconnue', () => {
    expect(detectMime('faux.png', Buffer.from('<script>'))).toBe(DEFAULT_MIME);
    expect(detectMime('image.svg', Buffer.from('<svg>'))).toBe(DEFAULT_MIME);
    expect(detectMime('page.html', Buffer.from('<html>'))).toBe(DEFAULT_MIME);
    expect(detectMime('sans-extension', Buffer.from('x'))).toBe(DEFAULT_MIME);
  });

  it('seuls les types sûrs sont prévisualisables', () => {
    expect(isPreviewable('image/png')).toBe(true);
    expect(isPreviewable('image/svg+xml')).toBe(false);
    expect(isPreviewable('text/html')).toBe(false);
    expect(isPreviewable(DEFAULT_MIME)).toBe(false);
  });
});

describe('sanitizeFileName', () => {
  it('retire séparateurs de chemin, caractères de contrôle et points initiaux', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('etcpasswd');
    expect(sanitizeFileName('..\\win\\a.txt')).toBe('wina.txt');
    expect(sanitizeFileName('a\u0000b\nc.txt')).toBe('abc.txt');
    expect(sanitizeFileName('.hidden')).toBe('hidden');
    expect(sanitizeFileName('  rapport final.pdf ')).toBe('rapport final.pdf');
    expect(sanitizeFileName('é'.repeat(300))).toHaveLength(200);
  });
  it('refuse un nom vide après nettoyage', () => {
    expect(sanitizeFileName('')).toBeNull();
    expect(sanitizeFileName('///')).toBeNull();
    expect(sanitizeFileName('...')).toBeNull();
  });
});

describe('parseRange', () => {
  it.each([
    [undefined, 100, { kind: 'full' }],
    ['bytes=0-9', 100, { kind: 'partial', start: 0, end: 9 }],
    ['bytes=90-', 100, { kind: 'partial', start: 90, end: 99 }],
    ['bytes=-10', 100, { kind: 'partial', start: 90, end: 99 }],
    ['bytes=-500', 100, { kind: 'partial', start: 0, end: 99 }],
    ['bytes=50-5000', 100, { kind: 'partial', start: 50, end: 99 }],
  ])('%s', (h, size, expected) => {
    expect(parseRange(h, size)).toEqual(expected);
  });
  it.each([
    'bytes=100-',
    'bytes=9-1',
    'bytes=-0',
    'bytes=-',
    'bytes=0-1,5-6',
    'octets=0-1',
    'bytes=a-b',
  ])('%s est refusée', (h) => {
    expect(parseRange(h, 100)).toEqual({ kind: 'invalid' });
  });
  it('une plage sur un fichier vide est refusée', () => {
    expect(parseRange('bytes=0-0', 0)).toEqual({ kind: 'invalid' });
    expect(parseRange(undefined, 0)).toEqual({ kind: 'full' });
  });
});
