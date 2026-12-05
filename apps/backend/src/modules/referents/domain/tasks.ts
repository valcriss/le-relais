import type { TaskStatus } from '@relais/contracts';

const DAY = 86_400_000;

/** Un prérequis n'est satisfait que s'il est TERMINÉ : « Sans suite » ne débloque rien (décision proposée, à valider). */
export const satisfies = (status: TaskStatus): boolean => status === 'DONE';

/** Passer à « En cours » ou « Terminée » exige que tous les prérequis soient satisfaits. */
export function canMove(to: TaskStatus, prerequisites: TaskStatus[]): boolean {
  if (to !== 'IN_PROGRESS' && to !== 'DONE') return true;
  return prerequisites.every(satisfies);
}

/** Échéance relative à l'activation (jamais d'action automatique à l'échéance). */
export function dueAt(activatedAt: Date, afterDays: number | null): Date | null {
  return afterDays === null ? null : new Date(activatedAt.getTime() + afterDays * DAY);
}

/**
 * Vrai si ajouter les prérequis `next` à `task` créerait un cycle (y compris entre dossiers).
 * `edges` : arêtes existantes « tâche → prérequis », hors celles de `task` qui vont être remplacées.
 */
export function createsCycle(
  edges: { taskId: string; prerequisiteId: string }[],
  task: string,
  next: string[],
): boolean {
  const needs = new Map<string, string[]>();
  for (const e of edges) {
    if (e.taskId === task) continue;
    needs.set(e.taskId, [...(needs.get(e.taskId) ?? []), e.prerequisiteId]);
  }
  needs.set(task, next);
  const seen = new Set<string>();
  const stack = [...next];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === task) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    stack.push(...(needs.get(current) ?? []));
  }
  return false;
}
