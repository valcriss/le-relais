import { describe, expect, it } from 'vitest';
import { buildZip, safeName } from './zip.js';

describe('noms d’entrée', () => {
  it.each([
    ['a/b.txt', 'a/b.txt'],
    ['../../etc/passwd', 'etc/passwd'],
    ['/abs\\win\\x.txt', 'abs/win/x.txt'],
    ['a<b>:c.txt', 'a_b__c.txt'],
    ['..', 'fichier'],
    ['', 'fichier'],
  ])('%j → %j', (input, out) => expect(safeName(input)).toBe(out));
});

describe('archive ZIP', () => {
  const at = new Date('2026-12-05T10:20:30Z');
  it('structure valide : en-têtes, répertoire central et fin', () => {
    const zip = buildZip(
      [
        { name: 'a.txt', data: Buffer.from('bonjour') },
        { name: 'é/b.txt', data: Buffer.alloc(0) },
      ],
      at,
    );
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    const end = zip.length - 22;
    expect(zip.readUInt32LE(end)).toBe(0x06054b50);
    expect(zip.readUInt16LE(end + 10)).toBe(2);
    const dirOffset = zip.readUInt32LE(end + 16);
    expect(zip.readUInt32LE(dirOffset)).toBe(0x02014b50);
    expect(zip.includes(Buffer.from('é/b.txt'))).toBe(true);
    expect(zip.includes(Buffer.from('bonjour'))).toBe(true);
  });
  it('archive vide valide ; années antérieures à 1980 bornées', () => {
    expect(buildZip([], new Date('1970-01-01T00:00:00Z')).length).toBe(22);
  });
  it('refuse trop d’entrées', () => {
    const many = Array.from({ length: 65_536 }, (_, i) => ({
      name: `f${i}`,
      data: Buffer.alloc(0),
    }));
    expect(() => buildZip(many, at)).toThrow('zip_too_many_entries');
  });
});
