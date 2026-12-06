import { describe, expect, it } from 'vitest';
import { type Candidate, selectExpired } from './retention.js';

const at = (iso: string, name = iso, keep = false): Candidate => ({
  name,
  createdAt: new Date(iso),
  keep,
});
const R = { daily: 3, weekly: 2, monthly: 2 };

describe('selectExpired', () => {
  it('ne supprime rien en dessous des limites', () => {
    expect(selectExpired([at('2026-12-05T01:00:00Z'), at('2026-12-04T01:00:00Z')], R)).toEqual([]);
    expect(selectExpired([], R)).toEqual([]);
  });

  it('conserve les 3 derniers jours, 2 semaines et 2 mois distincts, et la plus récente de chaque période', () => {
    const all = [
      at('2026-12-06T08:00:00Z', 'j0-matin'),
      at('2026-12-06T20:00:00Z', 'j0-soir'),
      at('2026-12-05T08:00:00Z', 'j1'),
      at('2026-12-04T08:00:00Z', 'j2'),
      at('2026-12-03T08:00:00Z', 'j3'), // même semaine ISO que j2 (lundi 30/11) : hors quota quotidien
      at('2026-11-25T08:00:00Z', 'nov-25'),
      at('2026-11-10T08:00:00Z', 'nov-10'),
      at('2026-10-20T08:00:00Z', 'oct'),
      at('2026-09-01T08:00:00Z', 'sep'),
    ];
    const expired = selectExpired(all, R);
    expect(expired).toContain('j0-matin'); // doublon du même jour
    expect(expired).not.toContain('j0-soir');
    expect(expired).not.toContain('j1');
    expect(expired).not.toContain('j2');
    expect(expired).toContain('j3');
    expect(expired).toContain('nov-10');
    expect(expired).toContain('sep');
    expect(expired).toContain('oct'); // seuls décembre et novembre sont conservés
    expect(expired).not.toContain('nov-25');
  });

  it('ne supprime jamais une sauvegarde protégée et ne la compte pas', () => {
    const all = [
      at('2026-12-06T08:00:00Z', 'p', true),
      at('2026-12-05T08:00:00Z', 'a'),
      at('2026-12-04T08:00:00Z', 'b'),
      at('2026-12-03T08:00:00Z', 'c'),
      at('2026-12-02T08:00:00Z', 'd'),
    ];
    const expired = selectExpired(all, { daily: 2, weekly: 0, monthly: 0 });
    expect(expired).not.toContain('p');
    expect(expired).toEqual(['c', 'd']);
  });

  it('gère le changement d’année pour les semaines ISO', () => {
    const all = [
      at('2027-01-01T08:00:00Z', 'a'),
      at('2026-12-31T08:00:00Z', 'b'),
      at('2026-12-28T08:00:00Z', 'c'),
    ];
    // 28/12/2026 (lundi) et 01/01/2027 (vendredi) appartiennent à la même semaine ISO 2026-W53.
    expect(selectExpired(all, { daily: 0, weekly: 1, monthly: 0 })).toEqual(['b', 'c']);
  });
});
