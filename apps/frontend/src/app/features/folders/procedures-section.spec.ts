import { TestBed } from '@angular/core/testing';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { flush, type } from '../auth/dom.testing';
import { ProceduresSection } from './procedures-section';
import { PROCEDURE, dialogsMock, foldersApi, problem } from './testing';

function setup(over: Parameters<typeof foldersApi>[0] = {}, dialogs = dialogsMock()) {
  const api = foldersApi(over);
  TestBed.configureTestingModule({
    providers: [
      { provide: FoldersApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(ProceduresSection);
  f.componentRef.setInput('folderId', 'r1');
  f.detectChanges();
  return { f, api, el: f.nativeElement as HTMLElement };
}

const btn = (el: HTMLElement, label: RegExp) =>
  Array.from(el.querySelectorAll('button')).find((b) => label.test(b.textContent!))!;

describe('ProceduresSection', () => {
  it('liste les procédures avec type, titre et dernière vérification', async () => {
    const { f, api, el } = setup();
    await flush(f);
    expect(api.procedures).toHaveBeenCalledWith('r1');
    expect(el.querySelector('summary')?.textContent).toContain('Restauration — Restauration');
    expect(el.querySelector('summary')?.textContent).toContain('jamais');
  });

  it('affiche la date de vérification et l’état vide', async () => {
    const withDate = setup({
      procedures: vi
        .fn()
        .mockResolvedValue([{ ...PROCEDURE, lastVerifiedAt: '2026-12-01T00:00:00.000Z' }]),
    });
    await flush(withDate.f);
    expect(withDate.el.querySelector('summary')?.textContent).toContain('2026');
    TestBed.resetTestingModule();
    const empty = setup({ procedures: vi.fn().mockResolvedValue([]) });
    await flush(empty.f);
    expect(empty.el.textContent).toContain('Aucune procédure');
  });

  it('erreur de chargement', async () => {
    const { f, el } = setup({
      procedures: vi.fn().mockRejectedValue(problem('x', 'Chargement impossible.')),
    });
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Chargement impossible.');
  });

  it('création : formulaire, enregistrement puis rechargement', async () => {
    const { f, api, el } = setup();
    await flush(f);
    btn(el, /Ajouter une procédure/).click();
    await flush(f);
    type(el, 'input[formcontrolname="title"]', 'Nouvelle');
    type(el, 'textarea', 'Étape 1');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.createProcedure).toHaveBeenCalledWith('r1', {
      kind: 'install',
      title: 'Nouvelle',
      body: 'Étape 1',
    });
    expect(api.procedures).toHaveBeenCalledTimes(2);
    expect(el.querySelector('form')).toBeNull();
  });

  it('titre vide : refus local', async () => {
    const { f, api, el } = setup();
    await flush(f);
    btn(el, /Ajouter une procédure/).click();
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.createProcedure).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('obligatoire');
  });

  it('modification : préremplit puis met à jour ; annulation ferme le formulaire', async () => {
    const { f, api, el } = setup();
    await flush(f);
    btn(el, /^\s*Modifier/).click();
    await flush(f);
    expect(el.querySelector<HTMLInputElement>('input[formcontrolname="title"]')!.value).toBe(
      'Restauration',
    );
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.updateProcedure).toHaveBeenCalledWith('p1', {
      kind: 'restore',
      title: 'Restauration',
      body: '1. Arrêter',
    });
    btn(el, /^\s*Modifier/).click();
    await flush(f);
    btn(el, /Annuler/).click();
    await flush(f);
    expect(el.querySelector('form')).toBeNull();
  });

  it('échec d’enregistrement : message d’erreur, formulaire conservé', async () => {
    const { f, el } = setup({
      createProcedure: vi.fn().mockRejectedValue(problem('x', 'Refusé.')),
    });
    await flush(f);
    btn(el, /Ajouter une procédure/).click();
    await flush(f);
    type(el, 'input[formcontrolname="title"]', 'T');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Refusé.');
    expect(el.querySelector('form')).not.toBeNull();
  });

  it('marquer comme vérifiée', async () => {
    const { f, api, el } = setup();
    await flush(f);
    btn(el, /Marquer comme vérifiée/).click();
    await flush(f);
    expect(api.updateProcedure).toHaveBeenCalledWith('p1', {
      lastVerifiedAt: expect.stringMatching(/^\d{4}-/),
    });
  });

  it('suppression confirmée, refusée, en échec', async () => {
    const ok = setup();
    await flush(ok.f);
    btn(ok.el, /^\s*Supprimer/).click();
    await flush(ok.f);
    expect(ok.api.deleteProcedure).toHaveBeenCalledWith('p1');
    TestBed.resetTestingModule();
    const no = setup({}, dialogsMock({ confirm: vi.fn().mockResolvedValue(false) }));
    await flush(no.f);
    btn(no.el, /^\s*Supprimer/).click();
    await flush(no.f);
    expect(no.api.deleteProcedure).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const ko = setup({
      deleteProcedure: vi.fn().mockRejectedValue(problem('x', 'Suppression impossible.')),
    });
    await flush(ko.f);
    btn(ko.el, /^\s*Supprimer/).click();
    await flush(ko.f);
    expect(ko.el.querySelector('[role="alert"]')?.textContent).toContain('Suppression impossible.');
  });
});
