import { describe, expect, it } from 'vitest';
import { RETRY_MINUTES, MAX_ATTEMPTS, retryDelayMinutes } from './delivery.js';
import {
  IsolationError,
  assertSimulationRecipients,
  maskEmail,
  normalizeEmail,
} from './recipients.js';

const REAL = ['proprio@exemple.test', 'Contact@Exemple.test'];

const code = (fn: () => void) => {
  try {
    fn();
  } catch (e) {
    return (e as IsolationError).code;
  }
  return 'ok';
};

describe('isolation des simulations', () => {
  it('accepte une liste de test distincte des destinataires réels', () => {
    expect(
      code(() => assertSimulationRecipients(['test@exemple.test'], ['Test@exemple.test'], REAL)),
    ).toBe('ok');
  });
  it('SIM-004 : bloque sans adresse de test ou sans destinataire final', () => {
    expect(code(() => assertSimulationRecipients(['a@x.test'], [], REAL))).toBe('no_allowlist');
    expect(code(() => assertSimulationRecipients([], ['a@x.test'], REAL))).toBe('no_allowlist');
  });
  it('SIM-003 : refuse une allowlist qui recoupe un destinataire réel, casse et espaces ignorés', () => {
    expect(
      code(() =>
        assertSimulationRecipients(['t@x.test'], ['t@x.test', ' CONTACT@exemple.TEST '], REAL),
      ),
    ).toBe('real_recipient');
  });
  it('SIM-002 : refuse un destinataire final hors allowlist ou réel', () => {
    expect(code(() => assertSimulationRecipients(['autre@x.test'], ['t@x.test'], REAL))).toBe(
      'not_allowlisted',
    );
    expect(
      code(() => assertSimulationRecipients(['proprio@exemple.test'], ['t@x.test'], REAL)),
    ).toBe('real_recipient');
  });
  it('normalise et masque', () => {
    expect(normalizeEmail('  A@B.Test ')).toBe('a@b.test');
    expect(maskEmail('Alice@Exemple.test')).toBe('a***@exemple.test');
    expect(maskEmail('sans-arobase')).toBe('s***@');
    expect(maskEmail('')).toBe('***@');
  });
});

describe('reprise des envois', () => {
  it('backoff croissant puis abandon', () => {
    expect(retryDelayMinutes(1)).toBe(1);
    expect(retryDelayMinutes(RETRY_MINUTES.length)).toBe(720);
    expect(retryDelayMinutes(MAX_ATTEMPTS)).toBeNull();
  });
});
