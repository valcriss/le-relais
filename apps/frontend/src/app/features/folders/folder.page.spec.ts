import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { flush, type } from '../auth/dom.testing';
import { FolderPage } from './folder.page';
import { DETAIL, SUMMARIES, dialogsMock, foldersApi, problem } from './testing';

function setup(
  over: Parameters<typeof foldersApi>[0] = {},
  dialogs = dialogsMock(),
  dialogResult: unknown = undefined,
) {
  const api = foldersApi(over);
  const open = vi.fn(() => ({ afterClosed: () => of(dialogResult) }));
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: FoldersApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
      { provide: MatDialog, useValue: { open } },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const f = TestBed.createComponent(FolderPage);
  f.componentRef.setInput('id', 'r1');
  f.detectChanges();
  return { f, api, open, navigate, dialogs, el: f.nativeElement as HTMLElement };
}

const btn = (el: HTMLElement, label: RegExp) =>
  Array.from(el.querySelectorAll('button')).find((b) => label.test(b.textContent!))!;

describe('FolderPage', () => {
  it('affiche la fiche : titre, fil d’Ariane, sous-dossiers, champs du template et sections', async () => {
    const { f, el } = setup();
    await flush(f);
    expect(el.querySelector('h1')?.textContent).toContain('Serveur A');
    expect(el.textContent).toContain('Serveur');
    expect(Array.from(el.querySelectorAll('ul.tree a')).map((a) => a.textContent)).toEqual([
      'Enfant 1',
    ]);
    expect(el.querySelector<HTMLInputElement>('input[formcontrolname="name"]')!.value).toBe(
      'Serveur A',
    );
    expect(el.querySelector<HTMLInputElement>('input[formcontrolname="lastVerified"]')!.value).toBe(
      '2026-12-01',
    );
    expect(el.querySelector<HTMLInputElement>('input[formcontrolname="bitwarden"]')!.value).toBe(
      'ref-1',
    );
    expect(el.querySelector('rl-template-fields')).not.toBeNull();
    for (const s of [
      'rl-procedures-section',
      'rl-contacts-section',
      'rl-documents-section',
      'rl-grants-section',
    ])
      expect(el.querySelector(s)).not.toBeNull();
  });

  it('enregistre avec la version, normalise les références et affiche la confirmation', async () => {
    const { f, api, el } = setup();
    await flush(f);
    type(el, 'input[formcontrolname="name"]', '  Renommé ');
    type(el, 'input[formcontrolname="bitwarden"]', 'a, ,b');
    type(el, 'input[formcontrolname="lastVerified"]', '');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.updateFolder).toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({
        version: 3,
        name: 'Renommé',
        bitwardenRefs: ['a', 'b'],
        lastVerifiedAt: null,
        config: { hoster: 'OVH' },
      }),
    );
    expect(el.textContent).toContain('Dossier enregistré.');
  });

  it('transmet la date de vérification en ISO', async () => {
    const { f, api, el } = setup();
    await flush(f);
    type(el, 'input[formcontrolname="lastVerified"]', '2027-02-03');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.updateFolder.mock.calls[0]![1].lastVerifiedAt).toBe('2027-02-03T00:00:00.000Z');
  });

  it('nom vide : refus local sans appel serveur', async () => {
    const { f, api, el } = setup();
    await flush(f);
    type(el, 'input[formcontrolname="name"]', '');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.updateFolder).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('obligatoire');
  });

  it('conflit de version : message d’erreur du serveur', async () => {
    const { f, el } = setup({
      updateFolder: vi.fn().mockRejectedValue(problem('version_conflict', 'Modifié ailleurs.')),
    });
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Modifié ailleurs.');
    expect(el.textContent).not.toContain('Dossier enregistré.');
  });

  it('aperçu des instructions : bascule', async () => {
    const { f, el } = setup();
    await flush(f);
    expect(el.querySelector('form rl-markdown')).toBeNull();
    btn(el, /Aperçu des instructions/).click();
    await flush(f);
    expect(el.querySelector('form rl-markdown')?.innerHTML).toContain('Consignes');
    expect(btn(el, /Masquer l’aperçu/)).toBeDefined();
  });

  it('dossier introuvable : erreur et retour', async () => {
    const { f, el } = setup({
      folder: vi.fn().mockRejectedValue(problem('not_found', 'Dossier introuvable.')),
    });
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('introuvable');
    expect(el.querySelector('a[href="/dossiers"]')).not.toBeNull();
    expect(el.querySelector('form')).toBeNull();
  });

  it('un dossier sans champ spécifique n’affiche pas de bloc de template', async () => {
    const { f, el } = setup({
      folder: vi.fn().mockResolvedValue({ ...DETAIL, template: 'documents' }),
    });
    await flush(f);
    expect(el.querySelector('rl-template-fields')).toBeNull();
  });

  it('sous-dossier : ouvre le dialogue avec le parent et navigue vers le créé', async () => {
    const { f, open, navigate, el } = setup({}, dialogsMock(), { ...DETAIL, id: 'new' });
    await flush(f);
    btn(el, /Sous-dossier/).click();
    await flush(f);
    expect(open).toHaveBeenCalledWith(expect.anything(), {
      data: { parentId: 'r1', parentName: 'Serveur A' },
    });
    expect(navigate).toHaveBeenCalledWith(['/dossiers', 'new']);
  });

  it('sous-dossier annulé : pas de navigation', async () => {
    const { f, navigate, el } = setup();
    await flush(f);
    btn(el, /Sous-dossier/).click();
    await flush(f);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('déplacement validé : recharge la fiche', async () => {
    const { f, api, open, el } = setup({}, dialogsMock(), true);
    await flush(f);
    btn(el, /^\s*Déplacer\s*$/).click();
    await flush(f);
    expect(open).toHaveBeenCalled();
    expect(api.folder).toHaveBeenCalledTimes(2);
  });

  it('déplacement annulé : pas de rechargement', async () => {
    const { f, api, el } = setup();
    await flush(f);
    btn(el, /^\s*Déplacer\s*$/).click();
    await flush(f);
    expect(api.folder).toHaveBeenCalledTimes(1);
  });

  it('déplacement : échec de la liste des dossiers', async () => {
    const { f, api, el } = setup();
    await flush(f);
    api.folders.mockRejectedValueOnce(problem('x', 'Liste indisponible.'));
    btn(el, /^\s*Déplacer\s*$/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Liste indisponible.');
  });

  it('suppression d’une racine : confirmation, réauthentification, retour à la liste', async () => {
    const { f, api, navigate, el } = setup();
    await flush(f);
    btn(el, /Supprimer/).click();
    await flush(f);
    expect(api.deleteFolder).toHaveBeenCalledWith('r1');
    expect(navigate).toHaveBeenCalledWith(['/dossiers']);
  });

  it('suppression d’un enfant : retour au parent', async () => {
    const { f, navigate, el } = setup({
      folder: vi.fn().mockResolvedValue({ ...DETAIL, id: 'c1', parentId: 'r1', rootId: 'r1' }),
    });
    await flush(f);
    btn(el, /Supprimer/).click();
    await flush(f);
    expect(navigate).toHaveBeenCalledWith(['/dossiers', 'r1']);
  });

  it('suppression refusée à la confirmation : rien n’est supprimé', async () => {
    const { f, api, el } = setup({}, dialogsMock({ confirm: vi.fn().mockResolvedValue(false) }));
    await flush(f);
    btn(el, /Supprimer/).click();
    await flush(f);
    expect(api.deleteFolder).not.toHaveBeenCalled();
  });

  it('réauthentification annulée : pas de navigation', async () => {
    const { f, navigate, el } = setup(
      {},
      dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) }),
    );
    await flush(f);
    btn(el, /Supprimer/).click();
    await flush(f);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('échec de suppression : message d’erreur', async () => {
    const { f, el } = setup({
      deleteFolder: vi.fn().mockRejectedValue(problem('x', 'Suppression refusée.')),
    });
    await flush(f);
    btn(el, /Supprimer/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Suppression refusée.');
  });

  it('fil d’Ariane : ancêtres seulement', async () => {
    const { f, el } = setup({
      folder: vi.fn().mockResolvedValue({
        ...DETAIL,
        id: 'c1',
        parentId: 'r1',
        rootId: 'r1',
        path: [
          { id: 'r1', name: 'Serveur A' },
          { id: 'c1', name: 'Enfant 1' },
        ],
      }),
      folders: vi.fn().mockResolvedValue(SUMMARIES),
    });
    await flush(f);
    expect(el.querySelector('nav a[href="/dossiers/r1"]')).not.toBeNull();
  });
});
