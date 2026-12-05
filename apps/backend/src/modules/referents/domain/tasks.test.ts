import { describe, expect, it } from 'vitest';
import { canMove, createsCycle, dueAt, satisfies } from './tasks.js';

describe('dépendances', () => {
  it('seule une tâche terminée satisfait un prérequis (Sans suite : non)', () => {
    expect(satisfies('DONE')).toBe(true);
    for (const s of ['TODO', 'IN_PROGRESS', 'WAITING', 'BLOCKED', 'DROPPED'] as const)
      expect(satisfies(s)).toBe(false);
  });
  it('démarrer ou terminer exige les prérequis ; les autres états restent libres', () => {
    expect(canMove('IN_PROGRESS', ['DONE', 'TODO'])).toBe(false);
    expect(canMove('DONE', ['DROPPED'])).toBe(false);
    expect(canMove('DONE', ['DONE'])).toBe(true);
    expect(canMove('IN_PROGRESS', [])).toBe(true);
    expect(canMove('WAITING', ['TODO'])).toBe(true);
    expect(canMove('DROPPED', ['TODO'])).toBe(true);
  });
});

describe('échéance relative', () => {
  it('activation + N jours ; absente sans délai', () => {
    const a = new Date('2026-12-01T00:00:00Z');
    expect(dueAt(a, 3)?.toISOString()).toBe('2026-12-04T00:00:00.000Z');
    expect(dueAt(a, 0)?.toISOString()).toBe(a.toISOString());
    expect(dueAt(a, null)).toBeNull();
  });
});

describe('cycles', () => {
  const e = (taskId: string, prerequisiteId: string) => ({ taskId, prerequisiteId });
  it('refuse l’auto-dépendance et les cycles directs ou longs', () => {
    expect(createsCycle([], 'a', ['a'])).toBe(true);
    expect(createsCycle([e('b', 'a')], 'a', ['b'])).toBe(true);
    expect(createsCycle([e('b', 'c'), e('c', 'a')], 'a', ['b'])).toBe(true);
  });
  it('accepte un graphe acyclique, losange compris', () => {
    expect(createsCycle([e('b', 'a'), e('c', 'a')], 'd', ['b', 'c'])).toBe(false);
    expect(createsCycle([e('b', 'a'), e('c', 'a')], 'a', [])).toBe(false);
  });
  it('remplace les arêtes existantes de la tâche modifiée', () => {
    expect(createsCycle([e('a', 'b'), e('b', 'c')], 'a', ['c'])).toBe(false);
  });
});
