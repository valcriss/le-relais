import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { flush, type } from '../auth/dom.testing';
import { DocumentPreviewDialog } from './document-preview.dialog';
import { DocumentsSection, formatSize } from './documents-section';
import { DOCUMENT, dialogsMock, foldersApi, problem } from './testing';

function setup(over: Parameters<typeof foldersApi>[0] = {}, dialogs = dialogsMock()) {
  const api = foldersApi(over);
  const open = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: FoldersApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
      { provide: MatDialog, useValue: { open } },
    ],
  });
  const f = TestBed.createComponent(DocumentsSection);
  f.componentRef.setInput('folderId', 'r1');
  f.detectChanges();
  return { f, api, open, el: f.nativeElement as HTMLElement };
}

const btn = (el: HTMLElement, label: RegExp) =>
  Array.from(el.querySelectorAll('button')).find((b) => label.test(b.textContent!))!;

function pick(el: HTMLElement, files: File[]) {
  const input = el.querySelector<HTMLInputElement>('#upload')!;
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change'));
}

describe('formatSize', () => {
  it('octets, Ko, Mo', () => {
    expect(formatSize(12)).toBe('12 o');
    expect(formatSize(2048)).toBe('2,0 Ko');
    expect(formatSize(3 * 1024 * 1024)).toBe('3,0 Mo');
  });
});

describe('DocumentsSection', () => {
  it('liste les documents avec taille et lien de téléchargement ; aperçu seulement si possible', async () => {
    const { f, el } = setup({
      documents: vi
        .fn()
        .mockResolvedValue([
          DOCUMENT,
          { ...DOCUMENT, id: 'd2', name: 'a.bin', previewable: false },
        ]),
    });
    await flush(f);
    const rows = el.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('2,0 Ko');
    expect(rows[0]!.querySelector('a')?.getAttribute('href')).toBe('/api/v1/documents/d1/content');
    expect(rows[0]!.querySelector('a')?.getAttribute('download')).toBe('Contrat.pdf');
    expect(
      Array.from(rows[0]!.querySelectorAll('button')).some((b) => /Aperçu/.test(b.textContent!)),
    ).toBe(true);
    expect(
      Array.from(rows[1]!.querySelectorAll('button')).some((b) => /Aperçu/.test(b.textContent!)),
    ).toBe(false);
  });

  it('état vide et erreur de chargement', async () => {
    const empty = setup({ documents: vi.fn().mockResolvedValue([]) });
    await flush(empty.f);
    expect(empty.el.textContent).toContain('Aucun document');
    TestBed.resetTestingModule();
    const bad = setup({ documents: vi.fn().mockRejectedValue(problem('x', 'Indisponible.')) });
    await flush(bad.f);
    expect(bad.el.querySelector('[role="alert"]')?.textContent).toContain('Indisponible.');
  });

  it('dépôt : envoie le fichier puis recharge', async () => {
    const { f, api, el } = setup();
    await flush(f);
    const file = new File(['synthétique'], 'note.txt', { type: 'text/plain' });
    pick(el, [file]);
    await flush(f);
    expect(api.uploadDocument).toHaveBeenCalledWith('r1', file);
    expect(api.documents).toHaveBeenCalledTimes(2);
    expect(el.querySelector('[role="status"]')).toBeNull();
  });

  it('dépôt sans fichier : rien ne part ; échec : message', async () => {
    const { f, api, el } = setup({
      uploadDocument: vi.fn().mockRejectedValue(problem('x', 'Trop volumineux.')),
    });
    await flush(f);
    pick(el, []);
    await flush(f);
    expect(api.uploadDocument).not.toHaveBeenCalled();
    pick(el, [new File(['x'], 'a.txt')]);
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Trop volumineux.');
  });

  it('aperçu : ouvre le dialogue dédié', async () => {
    const { f, open, el } = setup();
    await flush(f);
    btn(el, /Aperçu/).click();
    expect(open).toHaveBeenCalledWith(
      DocumentPreviewDialog,
      expect.objectContaining({ data: DOCUMENT }),
    );
  });

  it('renommage : formulaire, validation, annulation', async () => {
    const { f, api, el } = setup();
    await flush(f);
    btn(el, /Renommer/).click();
    await flush(f);
    expect(el.querySelector<HTMLInputElement>('form input')!.value).toBe('Contrat.pdf');
    type(el, 'form input', 'Nouveau.pdf');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.renameDocument).toHaveBeenCalledWith('d1', 'Nouveau.pdf');
    expect(el.querySelector('form')).toBeNull();
    btn(el, /Renommer/).click();
    await flush(f);
    btn(el, /Annuler/).click();
    await flush(f);
    expect(el.querySelector('form')).toBeNull();
  });

  it('renommage refusé par le serveur', async () => {
    const { f, el } = setup({
      renameDocument: vi.fn().mockRejectedValue(problem('x', 'Nom invalide.')),
    });
    await flush(f);
    btn(el, /Renommer/).click();
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Nom invalide.');
  });

  it('suppression confirmée, refusée, en échec', async () => {
    const ok = setup();
    await flush(ok.f);
    btn(ok.el, /^\s*Supprimer/).click();
    await flush(ok.f);
    expect(ok.api.deleteDocument).toHaveBeenCalledWith('d1');
    TestBed.resetTestingModule();
    const no = setup({}, dialogsMock({ confirm: vi.fn().mockResolvedValue(false) }));
    await flush(no.f);
    btn(no.el, /^\s*Supprimer/).click();
    await flush(no.f);
    expect(no.api.deleteDocument).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const ko = setup({ deleteDocument: vi.fn().mockRejectedValue(problem('x', 'Impossible.')) });
    await flush(ko.f);
    btn(ko.el, /^\s*Supprimer/).click();
    await flush(ko.f);
    expect(ko.el.querySelector('[role="alert"]')?.textContent).toContain('Impossible.');
  });
});
