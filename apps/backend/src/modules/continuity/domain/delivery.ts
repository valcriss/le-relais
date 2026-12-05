/** Délais de reprise après échec d'envoi, en minutes (backoff) ; au-delà, l'envoi est abandonné et signalé. */
export const RETRY_MINUTES = [1, 5, 15, 60, 240, 720] as const;
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;

/** Délai avant la tentative suivante (1 = première tentative déjà faite) ; null = abandon. */
export function retryDelayMinutes(attemptsDone: number): number | null {
  return RETRY_MINUTES[attemptsDone - 1] ?? null;
}
