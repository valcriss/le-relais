/**
 * Paramètres de session et de verrouillage. Valeurs PROPOSÉES (ADR 0014), à valider par le
 * propriétaire : la spécification demande de les fixer avant implémentation.
 */
const MIN = 60_000;
export const POLICIES = {
  setupSessionMs: 30 * MIN,
  mfaPendingMs: 5 * MIN,
  fullIdleMs: 30 * MIN,
  fullAbsoluteMs: 12 * 60 * MIN,
  reauthWindowMs: 10 * MIN,
  maxFailures: 5,
  lockoutMs: 15 * MIN,
  totpPeriodS: 30,
  totpWindow: 1,
  recoveryCodeCount: 10,
} as const;
