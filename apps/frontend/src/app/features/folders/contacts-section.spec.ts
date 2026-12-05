import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { FoldersApi } from '../../core/folders-api';
import { flush, type } from '../auth/dom.testing';
import { ContactsSection } from './contacts-section';
import { CONTACT, foldersApi, problem } from './testing';

const LINK = { contact: CONTACT, role: 'Astreinte', priority: 1, circumstances: 'Panne totale' };

function setup(over: Parameters<typeof foldersApi>[0] = {}) {
  const api = foldersApi(over);
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: FoldersApi, useValue: api }],
  });
  const f = TestBed.createComponent(ContactsSection);
  f.componentRef.setInput('folderId', 'r1');
  f.detectChanges();
  return { f, api, el: f.nativeElement as HTMLElement };
}

describe('ContactsSection', () => {
  it('sans lien : état vide et contact disponible à associer', async () => {
    const { f, el } = setup();
    await flush(f);
    expect(el.textContent).toContain('Aucun contact associé.');
    expect(el.querySelectorAll('#link-contact option')).toHaveLength(2);
  });

  it('avec lien : tableau, rôle et circonstances ; plus de contact disponible', async () => {
    const { f, el } = setup({ folderContacts: vi.fn().mockResolvedValue([LINK]) });
    await flush(f);
    expect(el.querySelector('tbody')?.textContent).toContain('Alex Martin');
    expect(el.querySelector('tbody')?.textContent).toContain('Astreinte — Panne totale');
    expect(el.querySelector('form')).toBeNull();
    expect(el.textContent).toContain('annuaire');
  });

  it('association : exige un contact puis envoie rôle, priorité et circonstances', async () => {
    const { f, api, el } = setup();
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.linkContact).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Choisissez un contact');
    const select = el.querySelector<HTMLSelectElement>('#link-contact')!;
    select.value = 'k1';
    select.dispatchEvent(new Event('change'));
    type(el, 'input[formcontrolname="role"]', 'Astreinte');
    type(el, 'input[formcontrolname="priority"]', '2');
    type(el, 'input[formcontrolname="circumstances"]', 'Panne');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.linkContact).toHaveBeenCalledWith('r1', 'k1', {
      role: 'Astreinte',
      priority: 2,
      circumstances: 'Panne',
    });
  });

  it('dissociation', async () => {
    const { f, api, el } = setup({ folderContacts: vi.fn().mockResolvedValue([LINK]) });
    await flush(f);
    Array.from(el.querySelectorAll('button'))
      .find((b) => /Dissocier/.test(b.textContent!))!
      .click();
    await flush(f);
    expect(api.unlinkContact).toHaveBeenCalledWith('r1', 'k1');
  });

  it('erreurs de chargement et d’action', async () => {
    const bad = setup({ folderContacts: vi.fn().mockRejectedValue(problem('x', 'Indisponible.')) });
    await flush(bad.f);
    expect(bad.el.querySelector('[role="alert"]')?.textContent).toContain('Indisponible.');
    TestBed.resetTestingModule();
    const ko = setup({
      folderContacts: vi.fn().mockResolvedValue([LINK]),
      unlinkContact: vi.fn().mockRejectedValue(problem('x', 'Refusé.')),
    });
    await flush(ko.f);
    Array.from(ko.el.querySelectorAll('button'))
      .find((b) => /Dissocier/.test(b.textContent!))!
      .click();
    await flush(ko.f);
    expect(ko.el.querySelector('[role="alert"]')?.textContent).toContain('Refusé.');
  });
});
