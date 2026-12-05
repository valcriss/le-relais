import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ApiProblem } from './api';
import { ContinuityApi } from './continuity-api';

function setup() {
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  return { api: TestBed.inject(ContinuityApi), http: TestBed.inject(HttpTestingController) };
}

const settings = { nDays: 30, xDays: 7, sendHour: 9, timeZone: 'Europe/Paris', testEveryDays: 30 };

describe('ContinuityApi', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  const cases: [string, (a: ContinuityApi) => Promise<unknown>, string, string, unknown?][] = [
    ['status', (a) => a.status(), 'GET', '/api/v1/continuity', {}],
    ['saveSettings', (a) => a.saveSettings(settings), 'PUT', '/api/v1/continuity/settings', {}],
    ['arm', (a) => a.arm(), 'POST', '/api/v1/continuity/arm', {}],
    ['disarm', (a) => a.disarm(), 'POST', '/api/v1/continuity/disarm', {}],
    ['confirm', (a) => a.confirm(), 'POST', '/api/v1/continuity/confirm', {}],
    ['takeover', (a) => a.takeover(), 'POST', '/api/v1/continuity/takeover', {}],
    [
      'startMaintenance',
      (a) => a.startMaintenance(),
      'POST',
      '/api/v1/continuity/maintenance/start',
      {},
    ],
    ['endMaintenance', (a) => a.endMaintenance(), 'POST', '/api/v1/continuity/maintenance/end', {}],
    [
      'unblockScheduler',
      (a) => a.unblockScheduler(),
      'POST',
      '/api/v1/continuity/scheduler/unblock',
      {},
    ],
    [
      'templates',
      (a) => a.templates(),
      'GET',
      '/api/v1/notifications/templates',
      { templates: [] },
    ],
    [
      'saveTemplate',
      (a) => a.saveTemplate('k/1', { subject: 's', text: 't', html: 'h' }),
      'PUT',
      '/api/v1/notifications/templates/k%2F1',
      {},
    ],
    [
      'resetTemplate',
      (a) => a.resetTemplate('k'),
      'DELETE',
      '/api/v1/notifications/templates/k',
      {},
    ],
    [
      'previewTemplate',
      (a) => a.previewTemplate('k', {}),
      'POST',
      '/api/v1/notifications/templates/k/preview',
      {},
    ],
    [
      'testAddresses',
      (a) => a.testAddresses(),
      'GET',
      '/api/v1/notifications/test-addresses',
      { addresses: [] },
    ],
    [
      'addTestAddress',
      (a) => a.addTestAddress('a@exemple.test'),
      'POST',
      '/api/v1/notifications/test-addresses',
      {},
    ],
    [
      'verifyTestAddress',
      (a) => a.verifyTestAddress('i', '123456'),
      'POST',
      '/api/v1/notifications/test-addresses/i/verify',
      {},
    ],
    [
      'removeTestAddress',
      (a) => a.removeTestAddress('i'),
      'DELETE',
      '/api/v1/notifications/test-addresses/i',
      null,
    ],
    ['runTests', (a) => a.runTests('all'), 'POST', '/api/v1/notifications/tests', { enqueued: 1 }],
    [
      'deliveries',
      (a) => a.deliveries('test'),
      'GET',
      '/api/v1/notifications/deliveries?scope=test',
      { deliveries: [] },
    ],
    [
      'recordResult',
      (a) => a.recordResult('i', 'inbox'),
      'POST',
      '/api/v1/notifications/deliveries/i/result',
      null,
    ],
    [
      'retryDelivery',
      (a) => a.retryDelivery('i'),
      'POST',
      '/api/v1/notifications/deliveries/i/retry',
      null,
    ],
    ['diagnostics', (a) => a.diagnostics(), 'GET', '/api/v1/notifications/diagnostics', {}],
    ['simulations', (a) => a.simulations(), 'GET', '/api/v1/simulations', { simulations: [] }],
    ['simulation', (a) => a.simulation('s'), 'GET', '/api/v1/simulations/s', {}],
    ['createSimulation', (a) => a.createSimulation(5, 2), 'POST', '/api/v1/simulations', {}],
    [
      'advanceSimulation',
      (a) => a.advanceSimulation('s', { days: 1 }),
      'POST',
      '/api/v1/simulations/s/advance',
      {},
    ],
    [
      'confirmSimulation',
      (a) => a.confirmSimulation('s'),
      'POST',
      '/api/v1/simulations/s/confirm',
      {},
    ],
    [
      'cancelSimulation',
      (a) => a.cancelSimulation('s'),
      'POST',
      '/api/v1/simulations/s/cancel',
      {},
    ],
    ['confirmWithToken', (a) => a.confirmWithToken('t', false), 'POST', '/api/v1/confirmation', {}],
    [
      'confirmWithToken (simulation)',
      (a) => a.confirmWithToken('t', true),
      'POST',
      '/api/v1/simulation-confirmation',
      {},
    ],
  ];

  it.each(cases)('%s', async (_n, call, method, url, body = {}) => {
    const { api, http } = setup();
    const p = call(api);
    const req = http.expectOne(url);
    expect(req.request.method).toBe(method);
    req.flush(body as object | null);
    await p;
  });

  it('le jeton public est envoyé dans le corps, jamais dans l’URL', async () => {
    const { api, http } = setup();
    const p = api.confirmWithToken('secret-token', false);
    const req = http.expectOne('/api/v1/confirmation');
    expect(req.request.url).not.toContain('secret-token');
    expect(req.request.body).toEqual({ token: 'secret-token' });
    req.flush({ confirmed: true });
    await p;
  });

  it('toute erreur devient une ApiProblem', async () => {
    const { api, http } = setup();
    const p = api.status();
    http
      .expectOne('/api/v1/continuity')
      .flush({ code: 'x', message: 'Refusé.' }, { status: 403, statusText: 'No' });
    await expect(p).rejects.toBeInstanceOf(ApiProblem);
  });
});
