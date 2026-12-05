import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { FoldersApi } from '../../core/folders-api';
import { click, flush, type } from '../auth/dom.testing';
import { DETAIL, foldersApi, problem } from './testing';
import { NewFolderDialog, type NewFolderData } from './new-folder.dialog';

function setup(data: NewFolderData, api = foldersApi()) {
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: FoldersApi, useValue: api },
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  const f = TestBed.createComponent(NewFolderDialog);
  f.detectChanges();
  return { f, close, api, el: f.nativeElement as HTMLElement };
}

describe('NewFolderDialog', () => {
  it('propose les dix templates et crée un dossier racine du type choisi', async () => {
    const { f, close, api, el } = setup({ parentId: null, parentName: null });
    await flush(f);
    expect(el.textContent).toContain('Dossier racine');
    const radios = el.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(radios).toHaveLength(10);
    expect(el.textContent).toContain('Nom de domaine');
    radios[5]!.dispatchEvent(new Event('change'));
    type(el, 'input[maxlength="200"]', '  Mon domaine ');
    await click(f, /Créer le dossier/);
    expect(api.createFolder).toHaveBeenCalledWith({
      template: 'domain',
      name: 'Mon domaine',
      parentId: null,
    });
    expect(close).toHaveBeenCalledWith({ ...DETAIL, id: 'new' });
  });

  it('crée un sous-dossier : le parent est rappelé', async () => {
    const { f, api, el } = setup({ parentId: 'r1', parentName: 'Serveur A' });
    await flush(f);
    expect(el.textContent).toContain('Dans « Serveur A »');
    type(el, 'input[maxlength="200"]', 'Enfant');
    await click(f, /Créer le dossier/);
    expect(api.createFolder).toHaveBeenCalledWith({
      template: 'generic',
      name: 'Enfant',
      parentId: 'r1',
    });
  });

  it('refuse un nom vide sans appeler le serveur', async () => {
    const { f, api, el } = setup({ parentId: null, parentName: null });
    await flush(f);
    await click(f, /Créer le dossier/);
    expect(api.createFolder).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Indiquez le nom');
  });

  it('affiche l’erreur du serveur et réactive le bouton', async () => {
    const api = foldersApi({
      createFolder: vi
        .fn()
        .mockRejectedValue(problem('max_depth', 'Profondeur maximale atteinte.')),
    });
    const { f, close, el } = setup({ parentId: null, parentName: null }, api);
    await flush(f);
    type(el, 'input[maxlength="200"]', 'X');
    await click(f, /Créer le dossier/);
    expect(close).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Profondeur maximale');
    expect(el.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  });

  it('signale l’échec de chargement des templates et ignore une icône inconnue', async () => {
    const api = foldersApi({
      templates: vi.fn().mockRejectedValue(problem('x', 'Chargement impossible.')),
    });
    const { f, el } = setup({ parentId: null, parentName: null }, api);
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Chargement impossible');
    const c = f.componentInstance as unknown as { icon(t: { icon: string }): unknown };
    expect(c.icon({ icon: 'icône-absente' })).toBeNull();
  });
});
