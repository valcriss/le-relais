import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Keyring, loadKeyring, randomToken, safeEqual } from './keyring.js';

const key = () => new Keyring(Buffer.alloc(32, 1));

describe('Keyring', () => {
  it('refuse une clé de taille incorrecte', () => {
    expect(() => new Keyring(Buffer.alloc(16))).toThrow('32 octets');
  });

  it('scelle puis rouvre un secret', () => {
    const k = key();
    const sealed = k.seal('secret-totp', 'ctx');
    expect(sealed).not.toContain('secret-totp');
    expect(k.open(sealed, 'ctx')).toBe('secret-totp');
  });

  it('produit des scellés différents pour un même clair (nonce aléatoire)', () => {
    const k = key();
    expect(k.seal('x', 'c')).not.toBe(k.seal('x', 'c'));
  });

  it('refuse un contexte différent (AAD)', () => {
    const k = key();
    expect(() => k.open(k.seal('x', 'a'), 'b')).toThrow();
  });

  it('refuse un scellé altéré', () => {
    const k = key();
    const raw = Buffer.from(k.seal('x', 'a'), 'base64url');
    raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 1;
    expect(() => k.open(raw.toString('base64url'), 'a')).toThrow();
  });

  it('refuse une clé différente', () => {
    expect(() => new Keyring(Buffer.alloc(32, 2)).open(key().seal('x', 'a'), 'a')).toThrow();
  });

  it('refuse un scellé trop court ou de version inconnue', () => {
    const k = key();
    expect(() => k.open('AAAA', 'a')).toThrow('invalide');
    const raw = Buffer.from(k.seal('x', 'a'), 'base64url');
    raw[0] = 9;
    expect(() => k.open(raw.toString('base64url'), 'a')).toThrow('invalide');
  });

  it("l'empreinte est déterministe, dépend de l'usage et de la clé", () => {
    const k = key();
    expect(k.hash('session', 'v')).toBe(k.hash('session', 'v'));
    expect(k.hash('session', 'v')).not.toBe(k.hash('csrf', 'v'));
    expect(k.hash('session', 'v')).not.toBe(new Keyring(Buffer.alloc(32, 2)).hash('session', 'v'));
  });

  it('charge la clé depuis un fichier', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relais-key-'));
    const file = join(dir, 'master');
    writeFileSync(file, `${Buffer.alloc(32, 3).toString('base64')}\n`);
    expect(loadKeyring(file).hash('a', 'b')).toBe(new Keyring(Buffer.alloc(32, 3)).hash('a', 'b'));
  });
});

describe('utilitaires', () => {
  it('randomToken produit des valeurs uniques et longues', () => {
    expect(randomToken()).not.toBe(randomToken());
    expect(randomToken().length).toBeGreaterThanOrEqual(43);
  });

  it('safeEqual compare en temps constant et gère les tailles différentes', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('Keyring.fileKey', () => {
  it('dérive une clé de 32 octets, stable par fichier et distincte entre fichiers et entre clés principales', () => {
    const k = new Keyring(Buffer.alloc(32, 1));
    expect(k.fileKey('a')).toHaveLength(32);
    expect(k.fileKey('a').equals(k.fileKey('a'))).toBe(true);
    expect(k.fileKey('a').equals(k.fileKey('b'))).toBe(false);
    expect(k.fileKey('a').equals(new Keyring(Buffer.alloc(32, 2)).fileKey('a'))).toBe(false);
  });
});
