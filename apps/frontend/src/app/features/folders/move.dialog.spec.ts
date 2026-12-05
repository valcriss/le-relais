import type { FolderDetail } from '@relais/contracts';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { click, flush } from '../auth/dom.testing';
import { MoveDialog } from './move.dialog';
import { DETAIL, NO_CHANGE, SUMMARIES, dialogsMock, foldersApi, problem } from './testing';

const FOLDER: FolderDetail = {
  ...DETAIL,
  id: 'c1',
  parentId: 'r1',
  rootId: 'r1',
  name: 'Enfant 1',
};
const CHILD_OF_CHILD = {
  id: 'g1',
  parentId: 'c1',
  template: 'generic',
  name: 'Petit',
  icon: 'folder',
  position: 0,
  priority: 'normal',
} as const;

function setup(
  over: Parameters<typeof foldersApi>[0] = {},
  dialogs = dialogsMock(),
  folder = FOLDER,
) {
  const api = foldersApi(over);
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: FoldersApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
      { provide: MAT_DIALOG_DATA, useValue: { folder, folders: [...SUMMARIES, CHILD_OF_CHILD] } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  const f = TestBed.createComponent(MoveDialog);
  f.detectChanges();
  return { f, api, close, dialogs, el: f.nativeElement as HTMLElement };
}

async function choose(f: ReturnType<typeof setup>['f'], value: string) {
  const select = (f.nativeElement as HTMLElement).querySelector<HTMLSelectElement>('#move-target')!;
  select.value = value;
  select.dispatchEvent(new Event('change'));
  await flush(f);
}

describe('MoveDialog', () => {
  it('exclut le dossier, ses descendants et son parent actuel ; propose la racine', () => {
    const { el } = setup();
    const labels = Array.from(el.querySelectorAll('#move-target option')).map((o) =>
      o.textContent!.trim(),
    );
    expect(labels).toEqual(['Choisir…', 'Racine (aucun parent)', 'Papiers']);
  });

  it('une racine ne propose pas « Racine » ; les chemins sont complets', () => {
    const { el } = setup({}, dialogsMock(), { ...FOLDER, id: 'r2', parentId: null, rootId: 'r2' });
    const labels = Array.from(el.querySelectorAll('#move-target option')).map((o) =>
      o.textContent!.trim(),
    );
    expect(labels).toContain('Serveur A › Enfant 1 › Petit');
    expect(labels).not.toContain('Racine (aucun parent)');
  });

  it('déplacement sans changement de droits : aperçu puis validation directe', async () => {
    const { f, api, close, el } = setup();
    await choose(f, 'r2');
    expect(api.movePreview).toHaveBeenCalledWith('c1', 'r2');
    expect(el.textContent).toContain('Aucun changement de droits');
    await click(f, /^\s*Déplacer\s*$/);
    expect(api.moveFolder).toHaveBeenCalledWith('c1', { parentId: 'r2' });
    expect(close).toHaveBeenCalledWith(true);
  });

  it('pertes de droits : liste les changements et exige la confirmation avant de déplacer', async () => {
    const preview = {
      changes: [
        { trustedUserId: 't1', displayName: 'Alice', before: true, after: false },
        { trustedUserId: 't2', displayName: 'Bruno', before: false, after: true },
      ],
      removedGrants: [{ trustedUserId: 't1', displayName: 'Alice' }],
      movedFolders: 3,
      documents: 2,
      requiresConfirmation: true,
    };
    const { f, api, close, el } = setup({ movePreview: vi.fn().mockResolvedValue(preview) });
    await choose(f, '__root__');
    expect(api.movePreview).toHaveBeenCalledWith('c1', null);
    expect(el.textContent).toContain('Alice : perd l’accès');
    expect(el.textContent).toContain('Bruno : gagne l’accès');
    expect(el.textContent).toContain('3 dossier(s)');
    expect(el.textContent).toContain('droits propres sont supprimés (Alice)');
    const submit = Array.from(el.querySelectorAll('button')).find((b) =>
      /^\s*Déplacer\s*$/.test(b.textContent!),
    )!;
    expect(submit.disabled).toBe(true);
    el.querySelector<HTMLInputElement>('input[type="checkbox"]')!.dispatchEvent(
      new Event('change'),
    );
    await flush(f);
    expect(submit.disabled).toBe(false);
    submit.click();
    await flush(f);
    expect(api.moveFolder).toHaveBeenCalledWith('c1', { parentId: null, confirmLosses: true });
    expect(close).toHaveBeenCalledWith(true);
  });

  it('changer de destination réinitialise la confirmation', async () => {
    const preview = {
      ...NO_CHANGE,
      requiresConfirmation: true,
      changes: [{ trustedUserId: 't', displayName: 'A', before: true, after: false }],
    };
    const { f, el } = setup({ movePreview: vi.fn().mockResolvedValue(preview) });
    await choose(f, 'r2');
    el.querySelector<HTMLInputElement>('input[type="checkbox"]')!.dispatchEvent(
      new Event('change'),
    );
    await choose(f, '__root__');
    expect(el.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
  });

  it('erreur d’aperçu (cycle…) : message, aucune validation possible', async () => {
    const { f, api, el } = setup({
      movePreview: vi.fn().mockRejectedValue(problem('folder_cycle', 'Cycle interdit.')),
    });
    await choose(f, 'r2');
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Cycle interdit');
    const submit = Array.from(el.querySelectorAll('button')).find((b) =>
      /^\s*Déplacer\s*$/.test(b.textContent!),
    )!;
    expect(submit.disabled).toBe(true);
    expect(api.moveFolder).not.toHaveBeenCalled();
  });

  it('erreur au déplacement : message et bouton réactivé', async () => {
    const { f, close, el } = setup({
      moveFolder: vi.fn().mockRejectedValue(problem('folder_cycle', 'Déplacement refusé.')),
    });
    await choose(f, 'r2');
    await click(f, /^\s*Déplacer\s*$/);
    expect(close).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Déplacement refusé');
  });

  it('réauthentification annulée : le dialogue reste ouvert', async () => {
    const dialogs = dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) });
    const { f, close } = setup({}, dialogs);
    await choose(f, 'r2');
    await click(f, /^\s*Déplacer\s*$/);
    expect(close).not.toHaveBeenCalled();
  });

  it('ne fait rien sans destination choisie', async () => {
    const { f, api } = setup();
    await (f.componentInstance as unknown as { submit(): Promise<void> }).submit();
    expect(api.moveFolder).not.toHaveBeenCalled();
  });
});
