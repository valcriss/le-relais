import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';

let app: FastifyInstance;

afterEach(async () => {
  await app.close();
});

const config = { host: '127.0.0.1', port: 0, logLevel: 'silent', version: '9.9.9' };

describe('GET /health', () => {
  it("retourne l'état et la version", async () => {
    app = await buildApp(config);
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', service: 'relais-backend', version: '9.9.9' });
  });

  it('envoie les en-têtes de sécurité', async () => {
    app = await buildApp(config);
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeDefined();
  });

  it('refuse par défaut une route inconnue', async () => {
    app = await buildApp(config);
    const res = await app.inject({ method: 'GET', url: '/inconnu' });
    expect(res.statusCode).toBe(404);
  });
});
