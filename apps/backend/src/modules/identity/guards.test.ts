import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { AppError } from '../../shared/errors.js';
import { authOf, originGuard, requireRecentAuth } from './presentation/guards.js';
import type { SessionService } from './application/session.service.js';

const req = (o: object) => o as unknown as FastifyRequest;
const deps = {
  sessions: {} as SessionService,
  cookieName: 'c',
  publicOrigin: 'https://relais.exemple.test',
};

describe('gardes', () => {
  it('authOf refuse une route sans garde de session (refus par défaut)', () => {
    expect(() => authOf(req({}))).toThrow(AppError);
    const session = { id: 's' };
    expect(authOf(req({ auth: session }))).toBe(session);
  });

  it("le garde d'origine ignore les méthodes sans effet", async () => {
    await expect(
      originGuard(deps)(req({ method: 'GET', headers: { origin: 'https://evil.test' } })),
    ).resolves.toBeUndefined();
  });

  it("le garde d'origine refuse une origine étrangère sur une mutation", async () => {
    await expect(
      originGuard(deps)(req({ method: 'POST', headers: { origin: 'https://evil.test' } })),
    ).rejects.toThrow(AppError);
    await expect(
      originGuard(deps)(req({ method: 'POST', headers: { origin: deps.publicOrigin } })),
    ).resolves.toBeUndefined();
  });

  it('la réauthentification récente est refusée sans session', async () => {
    await expect(requireRecentAuth(deps)(req({}))).rejects.toThrow(AppError);
  });
});
