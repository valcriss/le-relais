import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ApiProblem, csrfInterceptor } from './api';
import { ReferentApi, ReferentStore } from './referent-api';
import { referentGuard, referentLogoutGuard } from './referent-guard';
import { SessionStore } from './session.store';
import { SESSION } from '../features/referent/testing';

function setup() {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      provideHttpClient(withInterceptors([csrfInterceptor])),
      provideHttpClientTesting(),
    ],
  });
  return {
    api: TestBed.inject(ReferentApi),
    store: TestBed.inject(ReferentStore),
    http: TestBed.inject(HttpTestingController),
  };
}

describe('ReferentApi', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('échange le jeton et mémorise la session ; le CSRF de la session est envoyé aux mutations', async () => {
    const { api, store, http } = setup();
    const p = api.exchange('t'.repeat(43));
    const r = http.expectOne('/api/v1/referent/exchange');
    expect(r.request.method).toBe('POST');
    r.flush(SESSION);
    await p;
    expect(store.session()).toEqual(SESSION);
    expect(store.checked()).toBe(true);
    const q = api.comment('i/1', 'ok');
    const c = http.expectOne('/api/v1/referent/tasks/i%2F1/comments');
    expect(c.request.headers.get('X-CSRF-Token')).toBe('csrf-synthetique');
    c.flush({});
    await q;
  });

  it('le CSRF administrateur n’écrase pas celui de la session référent', async () => {
    const { api, store, http } = setup();
    TestBed.inject(SessionStore).set('full', 'csrf-admin');
    store.session.set(SESSION);
    const p = api.requestCode();
    const r = http.expectOne('/api/v1/referent/otp/request');
    expect(r.request.headers.get('X-CSRF-Token')).toBe('csrf-synthetique');
    expect(r.request.body).toEqual({ action: 'export' });
    r.flush(null);
    await p;
  });

  it('sans session, aucun en-tête CSRF n’est ajouté', async () => {
    const { api, http } = setup();
    const p = api.logout();
    const r = http.expectOne('/api/v1/referent/logout');
    expect(r.request.headers.has('X-CSRF-Token')).toBe(false);
    r.flush(null);
    await p;
  });

  it('restore : session valide, ou absente (401) sans erreur', async () => {
    const { api, store, http } = setup();
    let p = api.restore();
    http.expectOne('/api/v1/referent/session').flush(SESSION);
    expect(await p).toEqual(SESSION);
    p = api.restore();
    http
      .expectOne('/api/v1/referent/session')
      .flush({ code: 'unauthorized', message: 'x' }, { status: 401, statusText: 'x' });
    expect(await p).toBeNull();
    expect(store.session()).toBeNull();
  });

  it('logout efface la session même en cas d’échec', async () => {
    const { api, store, http } = setup();
    store.session.set(SESSION);
    const p = api.logout();
    http.expectOne('/api/v1/referent/logout').flush(null, { status: 500, statusText: 'x' });
    await expect(p).rejects.toBeInstanceOf(ApiProblem);
    expect(store.session()).toBeNull();
  });

  const cases: [string, (a: ReferentApi) => Promise<unknown>, string, string, unknown?][] = [
    ['dashboard', (a) => a.dashboard(), 'GET', '/api/v1/referent/dashboard', {}],
    ['folders', (a) => a.folders(), 'GET', '/api/v1/referent/folders', { folders: [] }],
    [
      'folders filtrés',
      (a) => a.folders('a b'),
      'GET',
      '/api/v1/referent/folders?search=a%20b',
      { folders: [] },
    ],
    ['folder', (a) => a.folder('x/1'), 'GET', '/api/v1/referent/folders/x%2F1', {}],
    [
      'procedures',
      (a) => a.procedures('f'),
      'GET',
      '/api/v1/referent/folders/f/procedures',
      { procedures: [] },
    ],
    [
      'contacts',
      (a) => a.contacts('f'),
      'GET',
      '/api/v1/referent/folders/f/contacts',
      { contacts: [] },
    ],
    [
      'documents',
      (a) => a.documents('f'),
      'GET',
      '/api/v1/referent/folders/f/documents',
      { documents: [] },
    ],
    ['search', (a) => a.search('é a'), 'GET', '/api/v1/referent/search?q=%C3%A9%20a', {}],
    ['directory', (a) => a.directory(), 'GET', '/api/v1/referent/directory', { people: [] }],
    ['tasks', (a) => a.tasks(), 'GET', '/api/v1/referent/tasks', { tasks: [] }],
    [
      'tasks filtrées',
      (a) => a.tasks({ folderId: 'f', status: 'DONE', mine: true }),
      'GET',
      '/api/v1/referent/tasks?folderId=f&status=DONE&mine=1',
      { tasks: [] },
    ],
    ['task', (a) => a.task('i'), 'GET', '/api/v1/referent/tasks/i', {}],
    ['setStatus', (a) => a.setStatus('i', 'DONE'), 'PATCH', '/api/v1/referent/tasks/i/status', {}],
    [
      'addTask',
      (a) => a.addTask('f', { title: 't' }),
      'POST',
      '/api/v1/referent/folders/f/tasks',
      {},
    ],
    ['verifyCode', (a) => a.verifyCode('123456'), 'POST', '/api/v1/referent/otp/verify', null],
    ['export', (a) => a.exportArchive(), 'POST', '/api/v1/referent/exports', new Blob(['z'])],
    [
      'export d’un dossier',
      (a) => a.exportArchive('f'),
      'POST',
      '/api/v1/referent/exports',
      new Blob(['z']),
    ],
  ];
  it.each(cases)('%s', async (_n, call, method, url, body) => {
    const { api, http } = setup();
    const p = call(api);
    const r = http.expectOne(url);
    expect(r.request.method).toBe(method);
    r.flush(body as object | null);
    await p;
  });

  it('URL de téléchargement d’un document', () => {
    expect(setup().api.documentUrl('d/1')).toBe('/api/v1/referent/documents/d%2F1/content');
  });

  it('une erreur d’API devient une ApiProblem', async () => {
    const { api, http } = setup();
    const p = api.dashboard();
    http
      .expectOne('/api/v1/referent/dashboard')
      .flush({ code: 'unauthorized', message: 'Non' }, { status: 401, statusText: 'x' });
    await expect(p).rejects.toMatchObject({ code: 'unauthorized', status: 401 });
  });
});

describe('gardes référent', () => {
  it('laisse passer avec une session, la restaure sinon, et renvoie vers la page neutre', async () => {
    const { api, store } = setup();
    store.session.set(SESSION);
    const run = (g: typeof referentGuard) =>
      TestBed.runInInjectionContext(() => g({} as never, {} as never));
    expect(await run(referentGuard)).toBe(true);
    store.session.set(null);
    vi.spyOn(api, 'restore').mockResolvedValue(SESSION);
    expect(await run(referentGuard)).toBe(true);
    vi.spyOn(api, 'restore').mockResolvedValue(null);
    const tree = await run(referentGuard);
    expect(TestBed.inject(Router).serializeUrl(tree as never)).toBe('/acces/terminee');
  });

  it('la déconnexion renvoie vers la page neutre même si le serveur échoue', async () => {
    const { api } = setup();
    vi.spyOn(api, 'logout').mockRejectedValue(new Error('x'));
    const tree = await TestBed.runInInjectionContext(() =>
      referentLogoutGuard({} as never, {} as never),
    );
    expect(TestBed.inject(Router).serializeUrl(tree as never)).toBe('/acces/terminee');
  });
});
