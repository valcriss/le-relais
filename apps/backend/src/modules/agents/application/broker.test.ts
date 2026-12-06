import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentBroker, MAX_JOBS_PER_AGENT, MAX_ORDER_LIFETIME_MS, type JobSpec } from './broker.js';

const spec: JobSpec = { kind: 'fs.list', resourceId: 'photos', path: '' };
const ok = { ok: true as const, meta: {}, body: Readable.from([]) };

afterEach(() => vi.useRealTimers());

describe('AgentBroker', () => {
  it('remet l’ordre à l’agent qui attend, puis transmet son résultat', async () => {
    const b = new AgentBroker();
    const polled = b.poll('a1', 1000);
    const result = b.submit('a1', spec, 5000);
    const [job] = await polled;
    expect(job).toMatchObject({ kind: 'fs.list', resourceId: 'photos', path: '' });
    expect(new Date(job!.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(b.complete('a1', job!.id, ok)).toBe(true);
    expect(await result).toBe(ok);
  });

  it('plafonne la durée de vie de l’ordre sans borner l’attente du résultat', async () => {
    const b = new AgentBroker();
    const polled = b.poll('a1', 1000);
    void b.submit('a1', spec, 6 * 3_600_000);
    const [job] = await polled;
    const life = new Date(job!.expiresAt).getTime() - Date.now();
    expect(life).toBeLessThanOrEqual(MAX_ORDER_LIFETIME_MS);
    expect(life).toBeGreaterThan(MAX_ORDER_LIFETIME_MS - 5000);
    b.drop('a1');
  });

  it('conserve les ordres déposés avant le poll, par paquets bornés', async () => {
    const b = new AgentBroker();
    for (let i = 0; i < 6; i++) void b.submit('a1', { ...spec, path: `p${i}` }, 5000);
    expect(await b.poll('a1', 10)).toHaveLength(4);
    expect(await b.poll('a1', 10)).toHaveLength(2);
    expect(await b.poll('a1', 10)).toEqual([]);
    b.drop('a1');
  });

  it('refuse un résultat inconnu, en double ou d’un autre agent', async () => {
    const b = new AgentBroker();
    const r = b.submit('a1', spec, 5000);
    const [job] = await b.poll('a1', 10);
    expect(b.complete('a2', job!.id, ok)).toBe(false);
    expect(b.complete('a1', 'inconnu', ok)).toBe(false);
    expect(b.complete('a1', job!.id, ok)).toBe(true);
    expect(b.complete('a1', job!.id, ok)).toBe(false);
    await r;
  });

  it('expire sans réponse et ne rejoue pas l’ordre expiré', async () => {
    vi.useFakeTimers();
    const b = new AgentBroker();
    const r = b.submit('a1', spec, 1000);
    vi.advanceTimersByTime(1001);
    expect(await r).toEqual({ ok: false, code: 'timeout' });
  });

  it('un appelant qui se déconnecte annule son ordre', async () => {
    const b = new AgentBroker();
    const ac = new AbortController();
    const r = b.submit('a1', spec, 5000, ac.signal);
    ac.abort();
    expect(await r).toEqual({ ok: false, code: 'aborted' });
    expect(await b.poll('a1', 5)).toEqual([]);
  });

  it('un agent déconnecté pendant l’attente n’avale aucun ordre', async () => {
    const b = new AgentBroker();
    const ac = new AbortController();
    const waiting = b.poll('a1', 10_000, ac.signal);
    ac.abort();
    expect(await waiting).toEqual([]);
    const r = b.submit('a1', spec, 5000);
    expect(await b.poll('a1', 10)).toHaveLength(1);
    b.drop('a1');
    await r;
  });

  it('limite le nombre d’ordres simultanés par agent', async () => {
    const b = new AgentBroker();
    for (let i = 0; i < MAX_JOBS_PER_AGENT; i++) void b.submit('a1', spec, 5000);
    expect(() => b.submit('a1', spec, 5000)).toThrow(/occupé/);
    expect(() => b.submit('a2', spec, 5000)).not.toThrow();
    b.drop('a1');
    b.drop('a2');
  });

  it('la révocation fait échouer les ordres et libère les attentes', async () => {
    const b = new AgentBroker();
    const waiting = b.poll('a1', 10_000);
    const r = b.submit('a1', spec, 5000);
    const r2 = b.submit('a1', spec, 5000);
    const [first] = await waiting;
    expect(first).toBeDefined();
    expect(await b.poll('a1', 10)).toHaveLength(1);
    const idle = b.poll('a1', 10_000);
    b.drop('a1');
    expect(await r).toEqual({ ok: false, code: 'agent_unavailable' });
    expect(await r2).toEqual({ ok: false, code: 'agent_unavailable' });
    expect(await idle).toEqual([]);
    expect(b.drop('inconnu')).toBeUndefined();
  });
});
