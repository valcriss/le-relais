import type { TaskStatus } from '@relais/contracts';

export const STATUS_LABEL: Record<TaskStatus, string> = {
  TODO: 'À faire',
  IN_PROGRESS: 'En cours',
  WAITING: 'En attente',
  BLOCKED: 'Bloquée',
  DONE: 'Terminée',
  DROPPED: 'Sans suite',
};

export const PRIORITY_LABEL: Record<string, string> = {
  low: 'Faible',
  normal: 'Normale',
  high: 'Élevée',
  critical: 'Critique',
};
