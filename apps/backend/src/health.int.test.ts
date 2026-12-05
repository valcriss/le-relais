import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { makeApp } from '../test/helpers.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = (await makeApp()).app;
});
afterAll(async () => {
  await app.close();
});

describe('santé et erreurs standardisées', () => {
  it("GET /health retourne l'état et la version", async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', service: 'relais-backend', version: '9.9.9' });
  });

  it('envoie les en-têtes de sécurité', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeDefined();
  });

  it('refuse par défaut une route inconnue, au format standard', async () => {
    const res = await app.inject({ method: 'GET', url: '/inconnu' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'not_found', correlationId: expect.any(String) });
  });

  it('reprend un identifiant de corrélation valide, en remplace un invalide', async () => {
    const ok = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-correlation-id': 'abc-12345678' },
    });
    expect(ok.headers['x-correlation-id']).toBe('abc-12345678');
    const bad = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-correlation-id': 'x y\n<script>' },
    });
    expect(bad.headers['x-correlation-id']).not.toContain('script');
  });

  it('rejette un corps non JSON avec une erreur 4xx standardisée', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'text/plain', origin: 'http://localhost:4200' },
      payload: 'a=b',
    });
    expect(res.statusCode).toBe(415);
    expect(res.json().code).toBe('bad_request');
  });
});
