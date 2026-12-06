import { TestBed } from '@angular/core/testing';
import type { BackupView, SystemStatus } from '@relais/contracts';
import { Dialogs } from '../../core/dialogs';
import { SystemApi } from '../../core/system-api';
import { button, flush, type } from '../auth/dom.testing';
import { dialogsMock, problem } from '../folders/testing';
import { SystemPage } from './system.page';

const SETTINGS = {
  autoBackup: false,
  autoEveryHours: 24,
  keepDaily: 7,
  keepWeekly: 4,
  keepMonthly: 6,
};
const STATUS: SystemStatus = {
  version: '1.0.0',
  now: '2026-12-05T10:00:00.000Z',
  maintenanceAt: null,
  safeModeAt: null,
  checks: [
    { id: 'database', label: 'Base de données', level: 'ok', detail: 'Joignable.' },
    { id: 'backup', label: 'Sauvegardes', level: 'warning', detail: 'Aucune sauvegarde.' },
    { id: 'scheduler', label: 'Scheduler', level: 'unknown', detail: 'Aucun passage.' },
    { id: 'plan', label: 'Plan', level: 'critical', detail: 'Bloqué.' },
  ],
  backups: {
    settings: SETTINGS,
    keyConfigured: false,
    count: 0,
    lastAt: null,
    independentCopy: false,
  },
};
const BACKUP: BackupView = {
  name: 'relais-20261205T100000Z-manual-abc123.rlb',
  createdAt: '2026-12-05T10:00:00.000Z',
  kind: 'manual',
  bytes: 2048,
  sha256: 'a'.repeat(64),
  appVersion: '1.0.0',
  schema: '20261211090000_systeme_sauvegardes',
  protected: false,
  verifiedAt: null,
  verifyOk: null,
};

function setup(over: Record<string, unknown> = {}, dialogs = dialogsMock(), backups = [BACKUP]) {
  const api = {
    status: vi.fn().mockResolvedValue(STATUS),
    backups: vi.fn().mockResolvedValue(backups),
    startMaintenance: vi.fn().mockResolvedValue(undefined),
    endMaintenance: vi.fn().mockResolvedValue(undefined),
    releaseSafeMode: vi.fn().mockResolvedValue(undefined),
    createBackup: vi.fn().mockResolvedValue(BACKUP),
    verifyBackup: vi.fn().mockResolvedValue({ ok: true }),
    setProtected: vi.fn().mockResolvedValue(BACKUP),
    deleteBackup: vi.fn().mockResolvedValue(undefined),
    saveSettings: vi.fn().mockResolvedValue(SETTINGS),
    key: vi.fn().mockResolvedValue({ key: 'CLE-BASE64' }),
    probeDownload: vi.fn().mockResolvedValue(undefined),
    downloadUrl: vi.fn(() => '/api/v1/backups/x/download'),
    ...over,
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: SystemApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(SystemPage);
  f.detectChanges();
  return { f, api, dialogs, el: f.nativeElement as HTMLElement };
}

describe('SystemPage', () => {
  it('affiche les constats avec libellés et états, et les sauvegardes', async () => {
    const { f, el } = setup();
    await flush(f);
    expect(el.textContent).toContain('Base de données');
    expect(el.textContent).toContain('Conforme');
    expect(el.textContent).toContain('Attention');
    expect(el.textContent).toContain('Inconnu');
    expect(el.textContent).toContain('Critique');
    expect(el.textContent).toContain(BACKUP.name);
    expect(el.textContent).toContain('Manuelle');
    expect(el.textContent).toContain('console arrêtée');
  });

  it('affiche l’état vide sans sauvegarde et signale une erreur de chargement', async () => {
    const empty = setup({}, dialogsMock(), []);
    await flush(empty.f);
    expect(empty.el.textContent).toContain('Aucune sauvegarde.');
    TestBed.resetTestingModule();
    const { f, el } = setup({ status: vi.fn().mockRejectedValue(problem('x', 'Indisponible.')) });
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Indisponible.');
  });

  it('crée une sauvegarde, affiche la clé puis la masque', async () => {
    const { f, api, el } = setup();
    await flush(f);
    button(el, /Créer une sauvegarde/).click();
    await flush(f);
    expect(api.createBackup).toHaveBeenCalled();
    button(el, /Afficher la clé/).click();
    await flush(f);
    expect(el.querySelector('#backup-key')?.textContent).toBe('CLE-BASE64');
    button(el, /Masquer la clé/).click();
    await flush(f);
    expect(el.querySelector('#backup-key')).toBeNull();
  });

  it('vérifie, protège, télécharge et supprime après confirmation', async () => {
    const { f, api, el, dialogs } = setup();
    await flush(f);
    button(el, /Vérifier/).click();
    await flush(f);
    expect(api.verifyBackup).toHaveBeenCalledWith(BACKUP.name);
    button(el, /Protéger/).click();
    await flush(f);
    expect(api.setProtected).toHaveBeenCalledWith(BACKUP.name, true);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    button(el, /Télécharger/).click();
    await flush(f);
    expect(api.probeDownload).toHaveBeenCalledWith(BACKUP.name);
    expect(click).toHaveBeenCalled();
    click.mockRestore();
    button(el, /Supprimer/).click();
    await flush(f);
    expect(dialogs.confirm).toHaveBeenCalled();
    expect(api.deleteBackup).toHaveBeenCalledWith(BACKUP.name);
  });

  it('ne supprime ni ne télécharge sans confirmation ou ré-authentification', async () => {
    const dialogs = dialogsMock({
      confirm: vi.fn().mockResolvedValue(false),
      withReauth: vi.fn().mockResolvedValue(undefined),
    });
    const { f, api, el } = setup({}, dialogs);
    await flush(f);
    button(el, /Supprimer/).click();
    await flush(f);
    expect(api.deleteBackup).not.toHaveBeenCalled();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    button(el, /Télécharger/).click();
    await flush(f);
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
    button(el, /Afficher la clé/).click();
    await flush(f);
    expect(el.querySelector('#backup-key')).toBeNull();
    button(el, /Créer une sauvegarde/).click();
    await flush(f);
    expect(api.createBackup).not.toHaveBeenCalled();
    button(el, /Démarrer la maintenance/).click();
    await flush(f);
    expect(api.startMaintenance).not.toHaveBeenCalled();
  });

  it('enregistre les réglages, refuse une valeur invalide', async () => {
    const { f, api, el } = setup();
    await flush(f);
    type(el, 'input[formcontrolname="autoEveryHours"]', '12');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.saveSettings).toHaveBeenCalledWith({ ...SETTINGS, autoEveryHours: 12 });
    expect(el.textContent).toContain('Réglages enregistrés.');
    api.saveSettings.mockClear();
    type(el, 'input[formcontrolname="autoEveryHours"]', '0');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it('démarre puis termine la maintenance', async () => {
    const { f, api, el } = setup();
    await flush(f);
    button(el, /Démarrer la maintenance/).click();
    await flush(f);
    expect(api.startMaintenance).toHaveBeenCalled();
    TestBed.resetTestingModule();
    const m = setup({
      status: vi.fn().mockResolvedValue({ ...STATUS, maintenanceAt: STATUS.now }),
    });
    await flush(m.f);
    expect(m.el.textContent).toContain('Maintenance en cours');
    button(m.el, /Terminer la maintenance/).click();
    await flush(m.f);
    expect(m.api.endMaintenance).toHaveBeenCalled();
  });

  it('mode sécurisé : reprise validée seulement après confirmation', async () => {
    const safe = { status: vi.fn().mockResolvedValue({ ...STATUS, safeModeAt: STATUS.now }) };
    const no = setup(safe, dialogsMock({ confirm: vi.fn().mockResolvedValue(false) }));
    await flush(no.f);
    expect(no.el.textContent).toContain('Mode sécurisé');
    button(no.el, /Valider la reprise/).click();
    await flush(no.f);
    expect(no.api.releaseSafeMode).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const yes = setup(safe);
    await flush(yes.f);
    button(yes.el, /Valider la reprise/).click();
    await flush(yes.f);
    expect(yes.api.releaseSafeMode).toHaveBeenCalled();
  });

  it('affiche les badges de vérification et signale les échecs d’action', async () => {
    const bad = { ...BACKUP, protected: true, verifyOk: false, kind: 'pre-restore' as const };
    const { f, el } = setup(
      { verifyBackup: vi.fn().mockRejectedValue(problem('x', 'Refusé.')) },
      dialogsMock(),
      [bad],
    );
    await flush(f);
    expect(el.textContent).toContain('Échec de vérification');
    expect(el.textContent).toContain('Protégée');
    expect(el.textContent).toContain('Avant restauration');
    button(el, /Vérifier/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Refusé.');
    TestBed.resetTestingModule();
    const ok = setup({}, dialogsMock(), [{ ...BACKUP, verifyOk: true }]);
    await flush(ok.f);
    expect(ok.el.textContent).toContain('Vérifiée');
  });
});
