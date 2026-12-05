import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCHEDULE as S,
  activated,
  afterSent,
  dueFrom,
  evaluate,
  expectedStep,
  isValidTimeZone,
  resetCycle,
  shiftDue,
  validateSchedule,
  zonedTime,
  type Cycle,
} from './cycle.js';

const iso = (d: Date | null) => d?.toISOString();

describe('échéances', () => {
  it('J+N à 09h00 heure de Paris (hiver : UTC+1)', () => {
    expect(iso(dueFrom(new Date('2027-01-01T12:00:00Z'), 30, S))).toBe('2027-01-31T08:00:00.000Z');
  });

  it('exemple de la spécification : J30 / J37 / J44 / J51', () => {
    const c0 = resetCycle(new Date('2027-01-01T08:00:00Z'), S);
    expect(iso(c0.nextDueAt)).toBe('2027-01-31T08:00:00.000Z');
    const c1 = afterSent(c0, 1, c0.nextDueAt!, S)!;
    expect(c1.state).toBe('AWAITING_CONFIRMATION');
    expect(iso(c1.nextDueAt)).toBe('2027-02-07T08:00:00.000Z');
    const c2 = afterSent(c1, 2, c1.nextDueAt!, S)!;
    expect(c2.state).toBe('REMINDER_1');
    expect(iso(c2.nextDueAt)).toBe('2027-02-14T08:00:00.000Z');
    const c3 = afterSent(c2, 3, c2.nextDueAt!, S)!;
    expect(c3.state).toBe('REMINDER_2');
    expect(iso(c3.nextDueAt)).toBe('2027-02-21T08:00:00.000Z');
    expect(evaluate(c3, c3.nextDueAt!)).toEqual({ kind: 'activate' });
    expect(activated(c3)).toEqual({
      state: 'CONTINUITY_ACTIVE',
      lastConfirmationAt: c3.lastConfirmationAt,
      nextDueAt: null,
    });
  });

  it('changement d’heure : l’heure locale d’envoi est conservée (passage à l’heure d’été)', () => {
    // 2027-03-28 : passage à l’heure d’été en Europe/Paris.
    expect(iso(dueFrom(new Date('2027-02-27T10:00:00Z'), 30, S))).toBe('2027-03-29T07:00:00.000Z');
    expect(iso(dueFrom(new Date('2027-10-20T10:00:00Z'), 10, S))).toBe('2027-10-30T07:00:00.000Z');
    // Retour à l’heure d’hiver le 31 octobre 2027.
    expect(iso(dueFrom(new Date('2027-10-20T10:00:00Z'), 12, S))).toBe('2027-11-01T08:00:00.000Z');
  });

  it('autre fuseau et autre heure', () => {
    const s = { ...S, timeZone: 'America/New_York', sendHour: 18 };
    expect(iso(dueFrom(new Date('2027-01-01T12:00:00Z'), 1, s))).toBe('2027-01-02T23:00:00.000Z');
  });

  it('jour local différent du jour UTC (23h30 UTC = lendemain à Paris)', () => {
    expect(iso(dueFrom(new Date('2027-01-01T23:30:00Z'), 1, S))).toBe('2027-01-03T08:00:00.000Z');
  });

  it('zonedTime : heure inexistante ramenée sans exception', () => {
    expect(zonedTime(2027, 3, 28, 2, 'Europe/Paris')).toBeInstanceOf(Date);
  });
});

describe('évaluation', () => {
  const c0 = resetCycle(new Date('2027-01-01T08:00:00Z'), S);

  it('rien avant l’échéance, étape 1 à l’échéance exacte', () => {
    expect(evaluate(c0, new Date('2027-01-31T07:59:59Z'))).toEqual({ kind: 'none' });
    expect(evaluate(c0, new Date('2027-01-31T08:00:00Z'))).toEqual({ kind: 'send', step: 1 });
  });

  it('étapes 2 et 3 selon l’état', () => {
    const at = new Date('2030-01-01T00:00:00Z');
    const base: Cycle = { state: 'AWAITING_CONFIRMATION', lastConfirmationAt: at, nextDueAt: at };
    expect(evaluate(base, at)).toEqual({ kind: 'send', step: 2 });
    expect(evaluate({ ...base, state: 'REMINDER_1' }, at)).toEqual({ kind: 'send', step: 3 });
    expect(evaluate({ ...base, state: 'REMINDER_2' }, at)).toEqual({ kind: 'activate' });
  });

  it('plan actif ou sans échéance : aucune action', () => {
    const at = new Date('2030-01-01T00:00:00Z');
    expect(
      evaluate({ state: 'CONTINUITY_ACTIVE', lastConfirmationAt: at, nextDueAt: at }, at),
    ).toEqual({ kind: 'none' });
    expect(evaluate({ state: 'STANDBY', lastConfirmationAt: at, nextDueAt: null }, at)).toEqual({
      kind: 'none',
    });
  });

  it('longue interruption : une seule étape par évaluation, jamais toutes les relances d’un coup', () => {
    const much = new Date('2030-01-01T00:00:00Z');
    expect(evaluate(c0, much)).toEqual({ kind: 'send', step: 1 });
    // L’envoi n’aboutit qu’à `much` : le délai X repart de l’envoi effectif.
    const c1 = afterSent(c0, 1, much, S)!;
    expect(iso(c1.nextDueAt)).toBe('2030-01-08T08:00:00.000Z');
    expect(evaluate(c1, much)).toEqual({ kind: 'none' });
  });

  it('afterSent ignore une étape qui n’est plus attendue (déjà avancée ou confirmée)', () => {
    expect(afterSent(c0, 2, new Date(), S)).toBeNull();
    expect(afterSent(activated(c0), 1, new Date(), S)).toBeNull();
  });

  it('expectedStep', () => {
    expect(expectedStep('STANDBY')).toBe(1);
    expect(expectedStep('REMINDER_2')).toBeNull();
    expect(expectedStep('CONTINUITY_ACTIVE')).toBeNull();
  });
});

describe('maintenance', () => {
  it('décale l’échéance de la durée de la maintenance', () => {
    const due = new Date('2027-01-31T08:00:00Z');
    const out = shiftDue(due, new Date('2027-01-10T00:00:00Z'), new Date('2027-01-12T12:00:00Z'));
    expect(iso(out)).toBe('2027-02-02T20:00:00.000Z');
  });
  it('sans échéance : null ; durée négative : inchangé', () => {
    expect(shiftDue(null, new Date(), new Date())).toBeNull();
    const due = new Date('2027-01-31T08:00:00Z');
    expect(
      shiftDue(due, new Date('2027-01-12T00:00:00Z'), new Date('2027-01-10T00:00:00Z')),
    ).toEqual(due);
  });
});

describe('validation du calendrier', () => {
  it('accepte les valeurs par défaut', () => {
    expect(validateSchedule(S)).toBeNull();
    expect(isValidTimeZone('Europe/Paris')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
  });
  it.each([
    [{ ...S, nDays: 0 }, 'N'],
    [{ ...S, nDays: 366 }, 'N'],
    [{ ...S, nDays: 1.5 }, 'N'],
    [{ ...S, xDays: 0 }, 'X'],
    [{ ...S, xDays: 91 }, 'X'],
    [{ ...S, sendHour: 24 }, 'heure'],
    [{ ...S, sendHour: -1 }, 'heure'],
    [{ ...S, timeZone: 'Nulle/Part' }, 'Fuseau'],
  ])('refuse %j', (s, mot) => {
    expect(validateSchedule(s)).toContain(mot);
  });
});
