import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { BackupSettings } from '@relais/contracts';
import { ApiProblem } from './api';
import { SystemApi } from './system-api';

const SETTINGS: BackupSettings = {
  autoBackup: true,
  autoEveryHours: 12,
  keepDaily: 7,
  keepWeekly: 4,
  keepMonthly: 6,
};

function setup() {
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  return { api: TestBed.inject(SystemApi), http: TestBed.inject(HttpTestingController) };
}

describe('SystemApi', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  const cases: [string, (a: SystemApi) => Promise<unknown>, string, string, unknown][] = [
    ['status', (a) => a.status(), 'GET', '/api/v1/system/status', {}],
    [
      'startMaintenance',
      (a) => a.startMaintenance(),
      'POST',
      '/api/v1/system/maintenance/start',
      null,
    ],
    ['endMaintenance', (a) => a.endMaintenance(), 'POST', '/api/v1/system/maintenance/end', null],
    [
      'releaseSafeMode',
      (a) => a.releaseSafeMode(),
      'POST',
      '/api/v1/system/safe-mode/release',
      null,
    ],
    ['backups', (a) => a.backups(), 'GET', '/api/v1/backups', { backups: [] }],
    ['createBackup', (a) => a.createBackup(), 'POST', '/api/v1/backups', {}],
    [
      'verifyBackup',
      (a) => a.verifyBackup('b/1.rlb'),
      'POST',
      '/api/v1/backups/b%2F1.rlb/verify',
      {},
    ],
    ['setProtected', (a) => a.setProtected('b1.rlb', true), 'PATCH', '/api/v1/backups/b1.rlb', {}],
    ['deleteBackup', (a) => a.deleteBackup('b1.rlb'), 'DELETE', '/api/v1/backups/b1.rlb', null],
    ['saveSettings', (a) => a.saveSettings(SETTINGS), 'PUT', '/api/v1/backups/settings', SETTINGS],
    ['key', (a) => a.key(), 'POST', '/api/v1/backups/key', { key: 'k' }],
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
    const p = api.probeDownload('b/1.rlb');
    const req = http.expectOne('/api/v1/backups/b%2F1.rlb/download');
    expect(req.request.headers.get('Range')).toBe('bytes=0-0');
    req.flush(new Blob(['x']));
    await p;
    expect(api.downloadUrl('b1.rlb')).toBe('/api/v1/backups/b1.rlb/download');
  });

  it('convertit les erreurs en ApiProblem', async () => {
    const { api, http } = setup();
    const p = api.status();
    http
      .expectOne('/api/v1/system/status')
      .flush({ code: 'forbidden', message: 'Non.' }, { status: 403, statusText: 'x' });
    await expect(p).rejects.toBeInstanceOf(ApiProblem);
  });
});
