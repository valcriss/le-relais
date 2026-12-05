import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import { FoldersApi } from '../../core/folders-api';
import { flush, type } from '../auth/dom.testing';
import { FoldersPage, flatten } from './folders.page';
import { DETAIL, SUMMARIES, foldersApi, problem } from './testing';

function setup(over: Parameters<typeof foldersApi>[0] = {}, dialogResult: unknown = undefined) {
  const api = foldersApi(over);
  const open = vi.fn(() => ({ afterClosed: () => of(dialogResult) }));
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: FoldersApi, useValue: api },
      { provide: MatDialog, useValue: { open } },
    ],
  });
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
  const f = TestBed.createComponent(FoldersPage);
  f.detectChanges();
  return { f, api, open, navigate, el: f.nativeElement as HTMLElement };
}

describe('FoldersPage', () => {
  it('affiche l’arborescence indentée avec priorité et icône de repli', async () => {
    const { f, el } = setup();
    await flush(f);
    const links = Array.from(el.querySelectorAll<HTMLAnchorElement>('ul.tree a'));
    expect(links.map((a) => a.querySelector('span')!.textContent)).toEqual([
      'Serveur A',
      'Enfant 1',
      'Papiers',
    ]);
    expect(links[0]!.getAttribute('href')).toBe('/dossiers/r1');
    expect(links[0]!.textContent).toContain('critique');
    expect(links[1]!.textContent).toContain('priorité haute');
    expect(links[2]!.textContent).not.toContain('·');
    expect(links[1]!.style.paddingLeft).toBe('2.25rem');
  });

  it('état vide', async () => {
    const { f, el } = setup({ folders: vi.fn().mockResolvedValue([]) });
    await flush(f);
    expect(el.textContent).toContain('Aucun dossier');
  });

  it('recherche à plat puis retour à l’arborescence', async () => {
    const { f, api, el } = setup();
    await flush(f);
    api.folders.mockResolvedValueOnce([SUMMARIES[1]]);
    type(el, 'input[type="search"]', ' Enfant ');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.folders).toHaveBeenLastCalledWith('Enfant');
    expect(el.querySelectorAll('ul.tree a')).toHaveLength(1);
    const back = Array.from(el.querySelectorAll('button')).find((b) =>
      /Afficher l’arborescence/.test(b.textContent!),
    )!;
    back.click();
    await flush(f);
    expect(api.folders).toHaveBeenLastCalledWith('');
    expect(el.querySelectorAll('ul.tree a')).toHaveLength(3);
    expect(el.textContent).not.toContain('Afficher l’arborescence');
  });

  it('erreur de chargement : message d’alerte', async () => {
    const { f, el } = setup({
      folders: vi.fn().mockRejectedValue(problem('boom', 'Chargement impossible.')),
    });
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Chargement impossible.');
  });

  it('création : ouvre le dialogue puis navigue vers le dossier créé', async () => {
    const { f, open, navigate, el } = setup({}, { ...DETAIL, id: 'new' });
    await flush(f);
    Array.from(el.querySelectorAll('button'))
      .find((b) => /Nouveau dossier/.test(b.textContent!))!
      .click();
    await flush(f);
    expect(open).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/dossiers', 'new']);
  });

  it('création annulée : pas de navigation', async () => {
    const { f, navigate, el } = setup();
    await flush(f);
    Array.from(el.querySelectorAll('button'))
      .find((b) => /Nouveau dossier/.test(b.textContent!))!
      .click();
    await flush(f);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('flatten ignore les orphelins et conserve l’ordre des frères', () => {
    const rows = flatten([...SUMMARIES, { ...SUMMARIES[1]!, id: 'x', parentId: 'absent' }]);
    expect(rows.map((r) => r.folder.id)).toEqual(['r1', 'c1', 'r2']);
  });
});
