import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db, makeApp, resetDb } from '../test/helpers.js';

beforeEach(resetDb);
afterAll(() => db.$disconnect());

describe('gestion des erreurs', () => {
  it('JSON mal formé : 400 générique sans détail', async () => {
    const { app } = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:4200' },
      payload: '{ pas du json',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'bad_request', message: 'Requête invalide.' });
  });

  it('erreur inattendue : 500 sans fuite de la cause, avec identifiant de corrélation', async () => {
    const { app } = await makeApp();
    app.get('/boom', async () => {
      throw new Error('secret-interne');
    });
    const res = await app.inject({ method: 'GET', url: '/boom' });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('secret-interne');
    expect(res.json().correlationId).toBeTruthy();
  });
});
