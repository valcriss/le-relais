/**
 * Cycle de continuité (docs/03) : logique PURE, sans base ni horloge système. Partagée par le plan réel et
 * par les simulations (qui l'appliquent à leur propre contexte) : une seule machine à états à tester.
 */
export const CONTINUITY_STATES = [
  'STANDBY',
  'AWAITING_CONFIRMATION',
  'REMINDER_1',
  'REMINDER_2',
  'CONTINUITY_ACTIVE',
] as const;
export type ContinuityState = (typeof CONTINUITY_STATES)[number];

export interface Schedule {
  /** Jours sans confirmation avant le premier e-mail (N). */
  nDays: number;
  /** Jours entre deux étapes (X). */
  xDays: number;
  /** Heure locale d'envoi (0-23). */
  sendHour: number;
  /** Fuseau IANA d'affichage et de calcul des échéances (stockées en UTC). */
  timeZone: string;
}

export const DEFAULT_SCHEDULE: Schedule = {
  nDays: 30,
  xDays: 7,
  sendHour: 9,
  timeZone: 'Europe/Paris',
};

export interface Cycle {
  state: ContinuityState;
  lastConfirmationAt: Date;
  /** Prochaine échéance (UTC) ; null une fois le plan activé. */
  nextDueAt: Date | null;
}

/** Étape d'envoi : 1 = demande de confirmation, 2 = première relance, 3 = dernière relance. */
export type SendStep = 1 | 2 | 3;
export type TemplateKey = 'confirmation_request' | 'reminder_1' | 'reminder_2';

export const STEP_TEMPLATE: Record<SendStep, TemplateKey> = {
  1: 'confirmation_request',
  2: 'reminder_1',
  3: 'reminder_2',
};

/** État atteint une fois l'e-mail de l'étape ACCEPTÉ par le serveur SMTP (jamais avant). */
const AFTER_STEP: Record<SendStep, ContinuityState> = {
  1: 'AWAITING_CONFIRMATION',
  2: 'REMINDER_1',
  3: 'REMINDER_2',
};

const EXPECTED_STEP: Partial<Record<ContinuityState, SendStep>> = {
  STANDBY: 1,
  AWAITING_CONFIRMATION: 2,
  REMINDER_1: 3,
};

export type Action = { kind: 'none' } | { kind: 'send'; step: SendStep } | { kind: 'activate' };

const FORMATS = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = FORMATS.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    FORMATS.set(timeZone, f);
  }
  return f;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

interface LocalParts {
  y: number;
  m: number;
  d: number;
}

function localParts(date: Date, timeZone: string): LocalParts & { asUtc: number } {
  const p: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(date)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  return {
    y: p['year']!,
    m: p['month']!,
    d: p['day']!,
    asUtc: Date.UTC(p['year']!, p['month']! - 1, p['day']!, p['hour']!, p['minute']!, p['second']!),
  };
}

/** Instant UTC correspondant à `hour`:00 à la date locale donnée (gère les changements d'heure). */
export function zonedTime(y: number, m: number, d: number, hour: number, timeZone: string): Date {
  const wall = Date.UTC(y, m - 1, d, hour);
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const at = new Date(guess);
    const offset = localParts(at, timeZone).asUtc - Math.floor(at.getTime() / 1000) * 1000;
    guess = wall - offset;
  }
  return new Date(guess);
}

/** `days` jours CALENDAIRES locaux après `base`, à l'heure d'envoi locale : insensible aux changements d'heure. */
export function dueFrom(base: Date, days: number, s: Schedule): Date {
  const { y, m, d } = localParts(base, s.timeZone);
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  return zonedTime(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
    s.sendHour,
    s.timeZone,
  );
}

/** Nouveau cycle après une confirmation : retour en veille, première échéance à J+N. */
export function resetCycle(now: Date, s: Schedule): Cycle {
  return { state: 'STANDBY', lastConfirmationAt: now, nextDueAt: dueFrom(now, s.nDays, s) };
}

/**
 * Action due à l'instant `now`. UNE seule action à la fois : après une longue interruption, les étapes
 * suivantes ne sont jamais rattrapées d'un coup (leur délai repart de l'envoi effectif, voir `afterSent`).
 */
export function evaluate(cycle: Cycle, now: Date): Action {
  if (cycle.state === 'CONTINUITY_ACTIVE' || cycle.nextDueAt === null) return { kind: 'none' };
  if (now.getTime() < cycle.nextDueAt.getTime()) return { kind: 'none' };
  const step = EXPECTED_STEP[cycle.state];
  return step ? { kind: 'send', step } : { kind: 'activate' };
}

/** Étape que le cycle attend ; null si plus aucun e-mail d'étape n'est attendu. */
export const expectedStep = (state: ContinuityState): SendStep | null =>
  EXPECTED_STEP[state] ?? null;

/**
 * Cycle après l'ACCEPTATION effective d'un e-mail d'étape : le délai X repart de l'envoi réel.
 * Retourne null si l'étape n'est plus celle attendue (cycle déjà confirmé ou avancé) : rien à appliquer.
 */
export function afterSent(
  cycle: Cycle,
  step: SendStep,
  effectiveAt: Date,
  s: Schedule,
): Cycle | null {
  if (EXPECTED_STEP[cycle.state] !== step) return null;
  return {
    state: AFTER_STEP[step],
    lastConfirmationAt: cycle.lastConfirmationAt,
    nextDueAt: dueFrom(effectiveAt, s.xDays, s),
  };
}

export function activated(cycle: Cycle): Cycle {
  return {
    state: 'CONTINUITY_ACTIVE',
    lastConfirmationAt: cycle.lastConfirmationAt,
    nextDueAt: null,
  };
}

/** Fin de maintenance : les échéances sont décalées de la durée de la maintenance. */
export function shiftDue(nextDueAt: Date | null, startedAt: Date, endedAt: Date): Date | null {
  if (nextDueAt === null) return null;
  return new Date(nextDueAt.getTime() + Math.max(0, endedAt.getTime() - startedAt.getTime()));
}

export function validateSchedule(s: Schedule): string | null {
  if (!Number.isInteger(s.nDays) || s.nDays < 1 || s.nDays > 365)
    return 'N doit être compris entre 1 et 365 jours.';
  if (!Number.isInteger(s.xDays) || s.xDays < 1 || s.xDays > 90)
    return 'X doit être compris entre 1 et 90 jours.';
  if (!Number.isInteger(s.sendHour) || s.sendHour < 0 || s.sendHour > 23)
    return 'L’heure d’envoi doit être comprise entre 0 et 23.';
  if (!isValidTimeZone(s.timeZone)) return 'Fuseau horaire inconnu.';
  return null;
}
