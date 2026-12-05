import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { flush, type } from '../auth/dom.testing';
import { GrantsSection } from './grants-section';
import { PERSON, SUMMARIES, dialogsMock, foldersApi, problem } from './testing';

function setup(
  over: Parameters<typeof foldersApi>[0] = {},
  dialogs = dialogsMock(),
  isRoot = true,
) {
  const api = foldersApi(over);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: FoldersApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(GrantsSection);
  f.componentRef.setInput('folderId', 'r1');
  f.componentRef.setInput('isRoot', isRoot);
  f.componentRef.setInput('rootName', 'Serveur A');
  f.detectChanges();
  return { f, api, dialogs, el: f.nativeElement as HTMLElement };
}

const btn = (el: HTMLElement, label: RegExp) =>
  Array.from(el.querySelectorAll('button')).find((b) => label.test(b.textContent!))!;

describe('GrantsSection', () => {
  it('sous-dossier : droits hérités de la racine, aucun appel de droits', async () => {
    const { f, api, el } = setup({}, dialogsMock(), false);
    await flush(f);
    expect(el.textContent).toContain('hérite des droits de sa racine « Serveur A »');
    expect(api.grants).not.toHaveBeenCalled();
    expect(el.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('racine : personnes et droits courants cochés', async () => {
    const { f, api, el } = setup();
    await flush(f);
    expect(api.grants).toHaveBeenCalledWith('r1');
    const box = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(true);
    expect(el.querySelector('.choice')?.textContent).toContain('Conjointe');
  });

  it('personne sans libellé ; liste vide', async () => {
    const noLabel = setup({ trustedUsers: vi.fn().mockResolvedValue([{ ...PERSON, label: '' }]) });
    await flush(noLabel.f);
    expect(noLabel.el.querySelector('.choice')?.textContent).not.toContain('—');
    TestBed.resetTestingModule();
    const empty = setup({ trustedUsers: vi.fn().mockResolvedValue([]) });
    await flush(empty.f);
    expect(empty.el.textContent).toContain('Aucune personne de confiance déclarée.');
  });

  it('enregistrement : réauthentification puis confirmation ; décocher retire le droit', async () => {
    const { f, api, el } = setup();
    await flush(f);
    el.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await flush(f);
    btn(el, /Enregistrer les droits/).click();
    await flush(f);
    expect(api.setGrants).toHaveBeenCalledWith('r1', []);
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Droits enregistrés.');
  });

  it('cocher ajoute le droit', async () => {
    const { f, api, el } = setup({
      grants: vi.fn().mockResolvedValue({ rootId: 'r1', trustedUserIds: [] }),
    });
    await flush(f);
    el.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await flush(f);
    btn(el, /Enregistrer les droits/).click();
    await flush(f);
    expect(api.setGrants).toHaveBeenCalledWith('r1', ['t1']);
  });

  it('réauthentification annulée : pas de confirmation', async () => {
    const { f, el } = setup({}, dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) }));
    await flush(f);
    btn(el, /Enregistrer les droits/).click();
    await flush(f);
    expect(el.querySelector('[role="status"]')).toBeNull();
  });

  it('échecs : chargement, enregistrement', async () => {
    const bad = setup({
      trustedUsers: vi.fn().mockRejectedValue(problem('x', 'Chargement impossible.')),
    });
    await flush(bad.f);
    expect(bad.el.querySelector('[role="alert"]')?.textContent).toContain('Chargement impossible.');
    TestBed.resetTestingModule();
    const ko = setup({ setGrants: vi.fn().mockRejectedValue(problem('x', 'Refusé.')) });
    await flush(ko.f);
    btn(ko.el, /Enregistrer les droits/).click();
    await flush(ko.f);
    expect(ko.el.querySelector('[role="alert"]')?.textContent).toContain('Refusé.');
  });

  it('aperçu « voir ce qu’elle voit » : dossiers visibles, ou aucun', async () => {
    const { f, api, el } = setup();
    await flush(f);
    btn(el, /Voir ce qu’elle voit/).click();
    await flush(f);
    expect(api.previewFor).toHaveBeenCalledWith('t1');
    expect(el.querySelector('h3')?.textContent).toContain('Alice');
    expect(el.querySelector('ul li')?.textContent).toBe(SUMMARIES[0]!.name);
    api.previewFor.mockResolvedValueOnce([]);
    btn(el, /Voir ce qu’elle voit/).click();
    await flush(f);
    expect(el.textContent).toContain('ne voit aucun dossier');
  });

  it('aperçu en échec', async () => {
    const { f, el } = setup({
      previewFor: vi.fn().mockRejectedValue(problem('x', 'Aperçu indisponible.')),
    });
    await flush(f);
    btn(el, /Voir ce qu’elle voit/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Aperçu indisponible.');
  });

  it('ajout d’une personne : nom requis, puis création et rechargement', async () => {
    const { f, api, el } = setup();
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.createTrusted).not.toHaveBeenCalled();
    type(el, 'form input', ' Bob ');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.createTrusted).toHaveBeenCalledWith('Bob');
    expect(api.trustedUsers).toHaveBeenCalledTimes(2);
  });

  it('ajout en échec', async () => {
    const { f, el } = setup({ createTrusted: vi.fn().mockRejectedValue(problem('x', 'Doublon.')) });
    await flush(f);
    type(el, 'form input', 'Bob');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Doublon.');
  });

  it('suppression d’une personne : confirmation + réauthentification ; refus ; échec', async () => {
    const ok = setup();
    await flush(ok.f);
    btn(ok.el, /^\s*Supprimer/).click();
    await flush(ok.f);
    expect(ok.api.deleteTrusted).toHaveBeenCalledWith('t1');
    TestBed.resetTestingModule();
    const no = setup({}, dialogsMock({ confirm: vi.fn().mockResolvedValue(false) }));
    await flush(no.f);
    btn(no.el, /^\s*Supprimer/).click();
    await flush(no.f);
    expect(no.api.deleteTrusted).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const ko = setup({ deleteTrusted: vi.fn().mockRejectedValue(problem('x', 'Impossible.')) });
    await flush(ko.f);
    btn(ko.el, /^\s*Supprimer/).click();
    await flush(ko.f);
    expect(ko.el.querySelector('[role="alert"]')?.textContent).toContain('Impossible.');
  });
});
