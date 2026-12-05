import { TestBed } from '@angular/core/testing';
import { Dialogs } from '../../core/dialogs';
import { RecipesApi } from '../../core/recipes-api';
import { button, flush, type } from '../auth/dom.testing';
import { dialogsMock, problem } from '../folders/testing';
import { ArchivesSection, formatBytes } from './archives-section';
import { ARCHIVE } from './testing';

const SHARE = {
  id: 's1',
  archiveId: 'ar1',
  createdAt: '2026-12-05T08:00:00.000Z',
  expiresAt: '2026-12-06T08:00:00.000Z',
  revokedAt: null,
  downloads: 1,
  maxDownloads: 3,
};

function setup(over: Record<string, unknown> = {}, dialogs = dialogsMock(), archives = [ARCHIVE]) {
  const api = {
    archives: vi.fn().mockResolvedValue(archives),
    verify: vi.fn().mockResolvedValue(ARCHIVE),
    setProtected: vi.fn().mockResolvedValue(ARCHIVE),
    deleteArchive: vi.fn().mockResolvedValue(undefined),
    key: vi.fn().mockResolvedValue({ key: 'CLE-BASE64' }),
    probeDownload: vi.fn().mockResolvedValue(undefined),
    downloadUrl: vi.fn(() => '/api/v1/archives/ar1/download'),
    shares: vi.fn().mockResolvedValue([SHARE]),
    createShare: vi
      .fn()
      .mockResolvedValue({ ...SHARE, url: 'https://console/api/v1/share/TOKEN/download' }),
    revokeShare: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: RecipesApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(ArchivesSection);
  f.componentRef.setInput('folderId', 'f1');
  f.detectChanges();
  return { f, api, el: f.nativeElement as HTMLElement };
}

describe('formatBytes', () => {
  it('formate les tailles en unités françaises', () => {
    expect(formatBytes(12)).toBe('12 o');
    expect(formatBytes(2048)).toContain('Ko');
    expect(formatBytes(3_500_000)).toContain('Mo');
    expect(formatBytes(5 * 1024 ** 3)).toContain('Go');
  });
});

describe('ArchivesSection', () => {
  it('recharge la liste quand la page signale une exécution terminée', async () => {
    const { f, api } = setup();
    await flush(f);
    const before = api.archives.mock.calls.length;
    f.componentRef.setInput('refreshTick', 1);
    await flush(f);
    expect(api.archives.mock.calls.length).toBe(before + 1);
  });

  it('liste les archives avec chiffrement, protection et état de chaque copie', async () => {
    const { f, el } = setup({}, dialogsMock(), [{ ...ARCHIVE, protected: true }]);
    await flush(f);
    const row = el.querySelector('tbody tr')!;
    expect(row.textContent).toContain(ARCHIVE.name);
    expect(row.textContent).toContain('Chiffrée');
    expect(row.textContent).toContain('Protégée');
    expect(row.textContent).toContain('Coffre local');
    expect(row.textContent).toContain('Conforme');
    expect(row.textContent).toContain('Corrompue');
    expect(row.textContent).toContain('Retirer la protection');
  });

  it('affiche un état vide, et n’offre ni clé ni partage quand ils ne s’appliquent pas', async () => {
    const empty = setup({}, dialogsMock(), []);
    await flush(empty.f);
    expect(empty.el.textContent).toContain('Aucune archive.');
    TestBed.resetTestingModule();
    const plain = setup({}, dialogsMock(), [
      { ...ARCHIVE, encrypted: false, sharingAllowed: false },
    ]);
    await flush(plain.f);
    expect(plain.el.textContent).not.toContain('Clé');
    expect(plain.el.textContent).not.toContain('Partager');
  });

  it('vérifie, protège et recharge', async () => {
    const { f, api, el } = setup();
    await flush(f);
    button(el, /Vérifier/).click();
    await flush(f);
    expect(api.verify).toHaveBeenCalledWith('ar1');
    button(el, /^\s*Protéger/).click();
    await flush(f);
    expect(api.setProtected).toHaveBeenCalledWith('ar1', true);
    expect(api.archives).toHaveBeenCalledTimes(3);
  });

  it('télécharge après sonde (ré-authentification) et abandonne si elle est refusée', async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const { f, api, el } = setup();
    await flush(f);
    button(el, /Télécharger/).click();
    await flush(f);
    expect(api.probeDownload).toHaveBeenCalledWith('ar1');
    expect(click).toHaveBeenCalledTimes(1);
    TestBed.resetTestingModule();
    const refuse = setup({}, dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) }));
    await flush(refuse.f);
    button(refuse.el, /Télécharger/).click();
    await flush(refuse.f);
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it('affiche puis masque la clé, après ré-authentification', async () => {
    const { f, api, el } = setup();
    await flush(f);
    button(el, /Clé/).click();
    await flush(f);
    expect(api.key).toHaveBeenCalledWith('ar1');
    expect(el.querySelector('code')?.textContent).toBe('CLE-BASE64');
    button(el, /Masquer la clé/).click();
    await flush(f);
    expect(el.querySelector('code')).toBeNull();
    TestBed.resetTestingModule();
    const abandon = setup({}, dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) }));
    await flush(abandon.f);
    button(abandon.el, /Clé/).click();
    await flush(abandon.f);
    expect(abandon.el.querySelector('code')).toBeNull();
  });

  it('supprime après confirmation ; refus de confirmation et erreur du serveur', async () => {
    const dialogs = dialogsMock({
      confirm: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
    });
    const { f, api, el } = setup(
      {
        deleteArchive: vi
          .fn()
          .mockRejectedValue(problem('archive_protected', 'Cette archive est protégée.')),
      },
      dialogs,
    );
    await flush(f);
    button(el, /Supprimer/).click();
    await flush(f);
    expect(api.deleteArchive).not.toHaveBeenCalled();
    button(el, /Supprimer/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('protégée');
  });

  it('crée un lien de partage affiché une seule fois, liste et révoque les liens', async () => {
    const { f, api, el } = setup();
    await flush(f);
    button(el, /Partager/).click();
    await flush(f);
    expect(el.textContent).toContain('1/3');
    type(el, 'input[formControlName="ttlHours"]', '2');
    type(el, 'input[formControlName="maxDownloads"]', '4');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.createShare).toHaveBeenCalledWith('ar1', { ttlHours: 2, maxDownloads: 4 });
    expect(el.textContent).toContain('https://console/api/v1/share/TOKEN/download');
    button(el, /Révoquer ce lien/).click();
    await flush(f);
    expect(api.revokeShare).toHaveBeenCalledWith('s1');
    button(el, /Fermer/).click();
    await flush(f);
    expect(el.textContent).not.toContain('Partage de');
  });

  it('affiche un lien révoqué ; ignore un formulaire invalide ; erreurs de partage', async () => {
    const revoked = { ...SHARE, revokedAt: '2026-12-05T09:00:00.000Z' };
    const { f, api, el } = setup({
      shares: vi.fn().mockResolvedValue([revoked]),
      createShare: vi.fn().mockRejectedValue(problem('sharing_disabled', 'Partage non autorisé.')),
    });
    await flush(f);
    button(el, /Partager/).click();
    await flush(f);
    expect(el.textContent).toContain('Révoqué');
    type(el, 'input[formControlName="ttlHours"]', '999');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.createShare).not.toHaveBeenCalled();
    type(el, 'input[formControlName="ttlHours"]', '5');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Partage non autorisé.');
  });

  it('un partage dont la ré-authentification est abandonnée ne crée aucun lien', async () => {
    const { f, api, el } = setup(
      {},
      dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) }),
    );
    await flush(f);
    button(el, /Partager/).click();
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.createShare).not.toHaveBeenCalled();
    expect(el.querySelector('code')).toBeNull();
  });

  it('affiche l’échec du chargement', async () => {
    const { f, el } = setup({
      archives: vi.fn().mockRejectedValue(problem('x', 'Chargement impossible.')),
    });
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Chargement impossible.');
  });
});
