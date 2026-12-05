import { TestBed } from '@angular/core/testing';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { flush, type } from '../auth/dom.testing';
import { ContactsPage } from './contacts.page';
import { CONTACT, dialogsMock, foldersApi, problem } from './testing';

function setup(over: Parameters<typeof foldersApi>[0] = {}, dialogs = dialogsMock()) {
  const api = foldersApi(over);
  TestBed.configureTestingModule({
    providers: [
      { provide: FoldersApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(ContactsPage);
  f.detectChanges();
  return { f, api, el: f.nativeElement as HTMLElement };
}

const btn = (el: HTMLElement, label: RegExp) =>
  Array.from(el.querySelectorAll('button')).find((b) => label.test(b.textContent!))!;
const submit = (el: HTMLElement) => el.querySelector('form')!.dispatchEvent(new Event('submit'));

describe('ContactsPage', () => {
  it('liste l’annuaire : entreprise, rôle et coordonnées', async () => {
    const { f, el } = setup();
    await flush(f);
    const cells = Array.from(el.querySelectorAll('tbody td')).map((c) => c.textContent!.trim());
    expect(cells[0]).toBe('Alex Martin');
    expect(cells[1]).toBe('Hébergeur — Support');
    expect(cells[2]).toBe('alex@exemple.test · 0102030405');
  });

  it('annuaire vide et erreur de chargement', async () => {
    const empty = setup({ contacts: vi.fn().mockResolvedValue([]) });
    await flush(empty.f);
    expect(empty.el.textContent).toContain('Aucun contact');
    TestBed.resetTestingModule();
    const bad = setup({ contacts: vi.fn().mockRejectedValue(problem('x', 'Indisponible.')) });
    await flush(bad.f);
    expect(bad.el.querySelector('[role="alert"]')?.textContent).toContain('Indisponible.');
  });

  it('création : normalise les adresses e-mail puis recharge', async () => {
    const { f, api, el } = setup();
    await flush(f);
    btn(el, /Nouveau contact/).click();
    await flush(f);
    expect(el.querySelector('h2')?.textContent).toContain('Nouveau contact');
    type(el, 'input[formcontrolname="name"]', ' Camille ');
    type(el, 'input[formcontrolname="emails"]', 'a@exemple.test, ,b@exemple.test');
    submit(el);
    await flush(f);
    expect(api.createContact).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Camille', emails: ['a@exemple.test', 'b@exemple.test'] }),
    );
    expect(api.contacts).toHaveBeenCalledTimes(2);
    expect(el.querySelector('form')).toBeNull();
  });

  it('nom vide : refus local', async () => {
    const { f, api, el } = setup();
    await flush(f);
    btn(el, /Nouveau contact/).click();
    await flush(f);
    submit(el);
    await flush(f);
    expect(api.createContact).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('obligatoire');
  });

  it('modification : préremplie, puis mise à jour ; annulation', async () => {
    const { f, api, el } = setup();
    await flush(f);
    btn(el, /^\s*Modifier/).click();
    await flush(f);
    expect(el.querySelector('h2')?.textContent).toContain('Modifier le contact');
    expect(el.querySelector<HTMLInputElement>('input[formcontrolname="emails"]')!.value).toBe(
      'alex@exemple.test',
    );
    submit(el);
    await flush(f);
    expect(api.updateContact).toHaveBeenCalledWith(
      'k1',
      expect.objectContaining({ name: 'Alex Martin' }),
    );
    btn(el, /^\s*Modifier/).click();
    await flush(f);
    btn(el, /Annuler/).click();
    await flush(f);
    expect(el.querySelector('form')).toBeNull();
  });

  it('enregistrement refusé : message, formulaire conservé', async () => {
    const { f, el } = setup({ createContact: vi.fn().mockRejectedValue(problem('x', 'Refusé.')) });
    await flush(f);
    btn(el, /Nouveau contact/).click();
    await flush(f);
    type(el, 'input[formcontrolname="name"]', 'Camille');
    submit(el);
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Refusé.');
    expect(el.querySelector('form')).not.toBeNull();
  });

  it('suppression confirmée, refusée, en échec', async () => {
    const ok = setup();
    await flush(ok.f);
    btn(ok.el, /^\s*Supprimer/).click();
    await flush(ok.f);
    expect(ok.api.deleteContact).toHaveBeenCalledWith('k1');
    TestBed.resetTestingModule();
    const no = setup({}, dialogsMock({ confirm: vi.fn().mockResolvedValue(false) }));
    await flush(no.f);
    btn(no.el, /^\s*Supprimer/).click();
    await flush(no.f);
    expect(no.api.deleteContact).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const ko = setup({ deleteContact: vi.fn().mockRejectedValue(problem('x', 'Impossible.')) });
    await flush(ko.f);
    btn(ko.el, /^\s*Supprimer/).click();
    await flush(ko.f);
    expect(ko.el.querySelector('[role="alert"]')?.textContent).toContain('Impossible.');
  });

  it('CONTACT synthétique : aucune donnée réelle', () => {
    expect(CONTACT.emails[0]).toMatch(/\.test$/);
  });
});
