import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { RecipeDefinition } from '@relais/contracts';
import { ApiProblem } from './api';
import { RecipesApi } from './recipes-api';

const DEF: RecipeDefinition = {
  steps: [],
  encrypt: false,
  destinationIds: [],
  keepLast: 3,
  everyHours: null,
  allowSharing: false,
};

function setup() {
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  return { api: TestBed.inject(RecipesApi), http: TestBed.inject(HttpTestingController) };
}

describe('RecipesApi', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  const cases: [string, (a: RecipesApi) => Promise<unknown>, string, string, unknown][] = [
    ['destinations', (a) => a.destinations(), 'GET', '/api/v1/destinations', { destinations: [] }],
    [
      'createDestination',
      (a) => a.createDestination({ name: 'N', agentId: 'a', resourceId: 'r' }),
      'POST',
      '/api/v1/destinations',
      {},
    ],
    [
      'deleteDestination',
      (a) => a.deleteDestination('d1'),
      'DELETE',
      '/api/v1/destinations/d1',
      null,
    ],
    ['recipes', (a) => a.recipes('f1'), 'GET', '/api/v1/folders/f1/recipes', { recipes: [] }],
    [
      'createRecipe',
      (a) => a.createRecipe('f1', { name: 'N', agentId: 'a', definition: DEF }),
      'POST',
      '/api/v1/folders/f1/recipes',
      {},
    ],
    [
      'updateRecipe',
      (a) => a.updateRecipe('r1', { name: 'N', definition: DEF }),
      'PUT',
      '/api/v1/recipes/r1',
      {},
    ],
    ['deleteRecipe', (a) => a.deleteRecipe('r1'), 'DELETE', '/api/v1/recipes/r1', null],
    ['run', (a) => a.run('r1'), 'POST', '/api/v1/recipes/r1/run', {}],
    ['jobs', (a) => a.jobs('r1'), 'GET', '/api/v1/recipes/r1/jobs', { jobs: [] }],
    ['job', (a) => a.job('j1'), 'GET', '/api/v1/jobs/j1', {}],
    ['cancel', (a) => a.cancel('j1'), 'POST', '/api/v1/jobs/j1/cancel', {}],
    ['archives', (a) => a.archives('f1'), 'GET', '/api/v1/folders/f1/archives', { archives: [] }],
    ['verify', (a) => a.verify('a1'), 'POST', '/api/v1/archives/a1/verify', {}],
    ['setProtected', (a) => a.setProtected('a1', true), 'PATCH', '/api/v1/archives/a1', {}],
    ['deleteArchive', (a) => a.deleteArchive('a1'), 'DELETE', '/api/v1/archives/a1', null],
    ['key', (a) => a.key('a1'), 'POST', '/api/v1/archives/a1/key', { key: 'k' }],
    ['shares', (a) => a.shares('a1'), 'GET', '/api/v1/archives/a1/shares', { shares: [] }],
    [
      'createShare',
      (a) => a.createShare('a1', { ttlHours: 1, maxDownloads: 1 }),
      'POST',
      '/api/v1/archives/a1/shares',
      {},
    ],
    ['revokeShare', (a) => a.revokeShare('s1'), 'DELETE', '/api/v1/shares/s1', null],
  ];

  it.each(cases)('%s : méthode et URL', async (_n, call, method, url, body) => {
    const { api, http } = setup();
    const p = call(api);
    const req = http.expectOne(url);
    expect(req.request.method).toBe(method);
    req.flush(body as never);
    await p;
  });

  it('la sonde de téléchargement demande un seul octet', async () => {
    const { api, http } = setup();
    const p = api.probeDownload('a/1');
    const req = http.expectOne('/api/v1/archives/a%2F1/download');
    expect(req.request.headers.get('Range')).toBe('bytes=0-0');
    req.flush(new Blob(['x']));
    await p;
    expect(api.downloadUrl('a1')).toBe('/api/v1/archives/a1/download');
  });

  it('convertit les erreurs en ApiProblem', async () => {
    const { api, http } = setup();
    const p = api.recipes('f1');
    http
      .expectOne('/api/v1/folders/f1/recipes')
      .flush({ code: 'forbidden', message: 'Non.' }, { status: 403, statusText: 'x' });
    await expect(p).rejects.toBeInstanceOf(ApiProblem);
  });
});
