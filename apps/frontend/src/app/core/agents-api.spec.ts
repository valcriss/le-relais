import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ApiProblem } from './api';
import { AgentsApi, sourceQuery } from './agents-api';
import { ReferentApi, ReferentStore } from './referent-api';

function setup() {
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  return { api: TestBed.inject(AgentsApi), http: TestBed.inject(HttpTestingController) };
}

describe('AgentsApi', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  const cases: [string, (a: AgentsApi) => Promise<unknown>, string, string, unknown][] = [
    ['agents', (a) => a.agents(), 'GET', '/api/v1/agents', { agents: [] }],
    ['agent', (a) => a.agent('a/1'), 'GET', '/api/v1/agents/a%2F1', {}],
    ['createEnrollment', (a) => a.createEnrollment('S'), 'POST', '/api/v1/agents/enrollment', {}],
    ['revoke', (a) => a.revoke('a1'), 'POST', '/api/v1/agents/a1/revoke', {}],
    ['deleteAgent', (a) => a.deleteAgent('a1'), 'DELETE', '/api/v1/agents/a1', null],
    ['sources', (a) => a.sources('f1'), 'GET', '/api/v1/folders/f1/sources', { sources: [] }],
    [
      'createSource',
      (a) => a.createSource('f1', { name: 'N', agentId: 'a1', resourceId: 'm' }),
      'POST',
      '/api/v1/folders/f1/sources',
      {},
    ],
    ['updateSource', (a) => a.updateSource('s1', { name: 'N' }), 'PATCH', '/api/v1/sources/s1', {}],
    ['deleteSource', (a) => a.deleteSource('s1'), 'DELETE', '/api/v1/sources/s1', null],
    [
      'listing',
      (a) => a.listing('s1', 'a b/c'),
      'GET',
      '/api/v1/sources/s1/list?path=a%20b%2Fc',
      {},
    ],
  ];

  it.each(cases)('%s : méthode et URL', async (_n, call, method, url, body) => {
    const { api, http } = setup();
    const p = call(api);
    const req = http.expectOne(url);
    expect(req.request.method).toBe(method);
    req.flush(body as never);
    await p;
  });

  it('convertit les erreurs en ApiProblem', async () => {
    const { api, http } = setup();
    const p = api.agents();
    http
      .expectOne('/api/v1/agents')
      .flush({ code: 'forbidden', message: 'Non.' }, { status: 403, statusText: 'x' });
    await expect(p).rejects.toBeInstanceOf(ApiProblem);
  });

  it('construit les URL de contenu et de miniature', () => {
    const { api } = setup();
    expect(api.contentUrl('s1', 'a/é.jpg', true)).toBe(
      '/api/v1/sources/s1/content?path=a%2F%C3%A9.jpg&inline=1',
    );
    expect(api.contentUrl('s1', 'x', false)).toContain('&inline=0');
    expect(api.thumbUrl('s1', 'x')).toBe('/api/v1/sources/s1/thumb?path=x');
    expect(sourceQuery('')).toBe('?path=');
  });
});

describe('ReferentApi : sources', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('sources, liste et URL passent par l’espace référent', async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    TestBed.inject(ReferentStore);
    const api = TestBed.inject(ReferentApi);
    const http = TestBed.inject(HttpTestingController);
    const p = api.sources('f1');
    http.expectOne('/api/v1/referent/folders/f1/sources').flush({ sources: [] });
    expect(await p).toEqual([]);
    const l = api.listing('s1', 'a');
    http
      .expectOne('/api/v1/referent/sources/s1/list?path=a')
      .flush({ path: 'a', entries: [], truncated: false });
    await l;
    expect(api.contentUrl('s1', 'a', false)).toBe(
      '/api/v1/referent/sources/s1/content?path=a&inline=0',
    );
    expect(api.thumbUrl('s1', 'a')).toBe('/api/v1/referent/sources/s1/thumb?path=a');
  });
});
