import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ApiProblem } from '../../core/api';
import { FoldersApi } from '../../core/folders-api';

function setup() {
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  return { api: TestBed.inject(FoldersApi), http: TestBed.inject(HttpTestingController) };
}

describe('FoldersApi', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  const cases: [string, (a: FoldersApi) => Promise<unknown>, string, string, unknown?][] = [
    ['templates', (a) => a.templates(), 'GET', '/api/v1/templates', { templates: [] }],
    ['folders', (a) => a.folders(), 'GET', '/api/v1/folders?limit=500', { folders: [] }],
    [
      'folders (recherche)',
      (a) => a.folders('a b'),
      'GET',
      '/api/v1/folders?limit=500&search=a%20b',
      { folders: [] },
    ],
    ['folder', (a) => a.folder('x/y'), 'GET', '/api/v1/folders/x%2Fy', {}],
    [
      'createFolder',
      (a) => a.createFolder({ template: 'generic', name: 'A' }),
      'POST',
      '/api/v1/folders',
      {},
    ],
    ['updateFolder', (a) => a.updateFolder('f', { version: 1 }), 'PATCH', '/api/v1/folders/f', {}],
    ['deleteFolder', (a) => a.deleteFolder('f'), 'DELETE', '/api/v1/folders/f', null],
    ['movePreview', (a) => a.movePreview('f', null), 'POST', '/api/v1/folders/f/move-preview', {}],
    [
      'moveFolder',
      (a) => a.moveFolder('f', { parentId: 'p' }),
      'POST',
      '/api/v1/folders/f/move',
      {},
    ],
    ['trustedUsers', (a) => a.trustedUsers(), 'GET', '/api/v1/trusted-users', { trustedUsers: [] }],
    ['createTrusted', (a) => a.createTrusted('A'), 'POST', '/api/v1/trusted-users', {}],
    ['deleteTrusted', (a) => a.deleteTrusted('t'), 'DELETE', '/api/v1/trusted-users/t', null],
    ['grants', (a) => a.grants('r'), 'GET', '/api/v1/roots/r/grants', {}],
    ['setGrants', (a) => a.setGrants('r', ['t']), 'PUT', '/api/v1/roots/r/grants', {}],
    ['previewFor', (a) => a.previewFor('t'), 'GET', '/api/v1/admin/preview/t', { folders: [] }],
    ['contacts', (a) => a.contacts(), 'GET', '/api/v1/contacts', { contacts: [] }],
    ['createContact', (a) => a.createContact({ name: 'A' }), 'POST', '/api/v1/contacts', {}],
    [
      'updateContact',
      (a) => a.updateContact('k', { name: 'B' }),
      'PATCH',
      '/api/v1/contacts/k',
      {},
    ],
    ['deleteContact', (a) => a.deleteContact('k'), 'DELETE', '/api/v1/contacts/k', null],
    [
      'folderContacts',
      (a) => a.folderContacts('f'),
      'GET',
      '/api/v1/folders/f/contacts',
      { contacts: [] },
    ],
    [
      'linkContact',
      (a) => a.linkContact('f', 'k', {}),
      'PUT',
      '/api/v1/folders/f/contacts/k',
      null,
    ],
    [
      'unlinkContact',
      (a) => a.unlinkContact('f', 'k'),
      'DELETE',
      '/api/v1/folders/f/contacts/k',
      null,
    ],
    [
      'procedures',
      (a) => a.procedures('f'),
      'GET',
      '/api/v1/folders/f/procedures',
      { procedures: [] },
    ],
    [
      'createProcedure',
      (a) => a.createProcedure('f', { kind: 'install', title: 'T', body: 'B' }),
      'POST',
      '/api/v1/folders/f/procedures',
      {},
    ],
    [
      'updateProcedure',
      (a) => a.updateProcedure('p', { title: 'T' }),
      'PATCH',
      '/api/v1/procedures/p',
      {},
    ],
    ['deleteProcedure', (a) => a.deleteProcedure('p'), 'DELETE', '/api/v1/procedures/p', null],
    ['documents', (a) => a.documents('f'), 'GET', '/api/v1/folders/f/documents', { documents: [] }],
    ['renameDocument', (a) => a.renameDocument('d', 'N'), 'PATCH', '/api/v1/documents/d', {}],
    ['deleteDocument', (a) => a.deleteDocument('d'), 'DELETE', '/api/v1/documents/d', null],
  ];

  it.each(cases)('%s', async (_n, call, method, url, body) => {
    const { api, http } = setup();
    const p = call(api);
    const req = http.expectOne(url);
    expect(req.request.method).toBe(method);
    req.flush(body ?? null);
    await p;
  });

  it('transmet le fichier en flux binaire avec son nom encodé', async () => {
    const { api, http } = setup();
    const file = new File(['abc'], 'Reçu é.pdf');
    const p = api.uploadDocument('f', file);
    const req = http.expectOne('/api/v1/folders/f/documents');
    expect(req.request.body).toBe(file);
    expect(req.request.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(req.request.headers.get('X-File-Name')).toBe(encodeURIComponent('Reçu é.pdf'));
    req.flush({});
    await p;
  });

  it('adresses de contenu et lecture texte', async () => {
    const { api, http } = setup();
    expect(api.contentUrl('a/b', false)).toBe('/api/v1/documents/a%2Fb/content');
    expect(api.contentUrl('d', true)).toBe('/api/v1/documents/d/content?inline=1');
    const p = api.documentText('d');
    http.expectOne('/api/v1/documents/d/content?inline=1').flush('bonjour');
    expect(await p).toBe('bonjour');
  });

  it('convertit les erreurs HTTP en ApiProblem', async () => {
    const { api, http } = setup();
    const p = api.folder('x');
    http
      .expectOne('/api/v1/folders/x')
      .flush(
        { code: 'not_found', message: 'Ressource introuvable.', correlationId: 'c' },
        { status: 404, statusText: 'x' },
      );
    await expect(p).rejects.toBeInstanceOf(ApiProblem);
    await expect(p).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });
});
