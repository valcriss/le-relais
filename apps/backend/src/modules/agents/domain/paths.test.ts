import { describe, expect, it } from 'vitest';
import { joinRel, normalizeRelPath } from './paths.js';

describe('normalizeRelPath', () => {
  it.each([
    ['', ''],
    ['/', ''],
    ['a', 'a'],
    ['a//b/./c/', 'a/b/c'],
    ['/photos/2026', 'photos/2026'],
  ])('normalise %j', (raw, want) => expect(normalizeRelPath(raw)).toBe(want));

  it.each(['..', 'a/../b', '../etc', 'a/..', 'a\\b', 'a\0b', 'x'.repeat(256), 'a/'.repeat(600)])(
    'refuse %j',
    (raw) => expect(normalizeRelPath(raw)).toBeNull(),
  );
});

describe('joinRel', () => {
  it('assemble sans séparateur superflu', () => {
    expect(joinRel('', '')).toBe('');
    expect(joinRel('a', '')).toBe('a');
    expect(joinRel('', 'b')).toBe('b');
    expect(joinRel('a', 'b/c')).toBe('a/b/c');
  });
});
