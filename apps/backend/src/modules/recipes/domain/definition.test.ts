import type { RecipeDefinition } from '@relais/contracts';
import { describe, expect, it } from 'vitest';
import { archiveName, isDisruptive, normalizeDefinition, validExclusion } from './definition.js';
import { planSteps } from './plan.js';

const ctx = {
  agentId: 'a1',
  resources: [
    { id: 'docs', kind: 'files', disruptive: false },
    { id: 'dump', kind: 'command', disruptive: false },
    { id: 'stop', kind: 'command', disruptive: true },
    { id: 'start', kind: 'command', disruptive: false },
  ],
  destinations: [
    { id: 'd1', agentId: 'a1' },
    { id: 'd2', agentId: 'a2' },
  ],
};
const base: RecipeDefinition = {
  steps: [{ kind: 'files', resourceId: 'docs', path: '/a//b/./c/', exclude: ['*.tmp', '*.tmp'] }],
  encrypt: false,
  destinationIds: ['d1', 'd1'],
  keepLast: 2,
  everyHours: 12,
  allowSharing: false,
};

describe('validExclusion', () => {
  it.each([
    ['*.tmp', true],
    ['cache/*', true],
    ['', false],
    ['../x', false],
    ['/abs', false],
    ['a\\b', false],
    ['a\0b', false],
    ['x'.repeat(201), false],
  ])('%j → %s', (p, ok) => expect(validExclusion(p)).toBe(ok));
});

describe('normalizeDefinition', () => {
  it('normalise les chemins, déduplique exclusions et destinations', () => {
    const out = normalizeDefinition(base, ctx);
    expect(out.steps[0]).toEqual({
      kind: 'files',
      resourceId: 'docs',
      path: 'a/b/c',
      exclude: ['*.tmp'],
    });
    expect(out.destinationIds).toEqual(['d1']);
  });

  it('une commande perturbante conserve son rétablissement ; jamais planifiée', () => {
    const disruptive: RecipeDefinition = {
      ...base,
      everyHours: null,
      steps: [{ kind: 'command', commandId: 'stop', undoCommandId: 'start' }],
    };
    const out = normalizeDefinition(disruptive, ctx);
    expect(out.steps[0]).toEqual({ kind: 'command', commandId: 'stop', undoCommandId: 'start' });
    expect(isDisruptive(out, ctx.resources)).toBe(true);
    expect(isDisruptive(base, ctx.resources)).toBe(false);
    expect(() => normalizeDefinition({ ...disruptive, everyHours: 1 }, ctx)).toThrow(/planifiée/);
  });

  it.each([
    ['ressource inconnue', { steps: [{ kind: 'files', resourceId: 'x', path: '', exclude: [] }] }],
    [
      'ressource non fichiers',
      { steps: [{ kind: 'files', resourceId: 'dump', path: '', exclude: [] }] },
    ],
    [
      'chemin invalide',
      { steps: [{ kind: 'files', resourceId: 'docs', path: '..', exclude: [] }] },
    ],
    [
      'exclusion invalide',
      { steps: [{ kind: 'files', resourceId: 'docs', path: '', exclude: ['..'] }] },
    ],
    ['commande inconnue', { steps: [{ kind: 'command', commandId: 'x' }] }],
    ['perturbante sans rétablissement', { steps: [{ kind: 'command', commandId: 'stop' }] }],
    [
      'rétablissement inconnu',
      { steps: [{ kind: 'command', commandId: 'stop', undoCommandId: 'x' }] },
    ],
    [
      'rétablissement sur commande sûre',
      { steps: [{ kind: 'command', commandId: 'dump', undoCommandId: 'start' }] },
    ],
    ['destination d’un autre agent', { destinationIds: ['d2'] }],
    ['destination inconnue', { destinationIds: ['x'] }],
  ] as [string, Partial<RecipeDefinition>][])('refuse : %s', (_n, over) => {
    expect(() => normalizeDefinition({ ...base, ...over }, ctx)).toThrow();
  });
});

describe('archiveName et planSteps', () => {
  it('produit un nom accepté par l’agent', () => {
    const n = archiveName(
      'Sauvegarde Été — Éléphants & Co',
      new Date('2026-12-05T10:11:12.345Z'),
      '018f-ABCDEF-123456',
    );
    expect(n).toBe('sauvegarde-ete-elephants-co-20261205T101112Z-123456.tar.gz');
  });

  it('retombe sur « recette » pour un nom sans caractère exploitable', () => {
    expect(archiveName('***', new Date('2026-01-01T00:00:00Z'), 'abcdef123456')).toBe(
      'recette-20260101T000000Z-123456.tar.gz',
    );
    expect(archiveName('x'.repeat(200), new Date(0), 'ffffff')).toMatch(/^x{60}-/);
  });

  it('planifie étapes, assemblage et un dépôt par destination', () => {
    const steps = planSteps(
      {
        ...base,
        steps: [
          { kind: 'files', resourceId: 'docs', path: '', exclude: [] },
          { kind: 'command', commandId: 'dump' },
        ],
      },
      ['A', 'B'],
    );
    expect(steps.map((s) => s.kind)).toEqual(['files', 'command', 'package', 'deposit', 'deposit']);
    expect(steps[0]!.label).toContain('« / »');
    expect(steps[4]!.label).toContain('« B »');
  });
});
