import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { flush } from '../auth/dom.testing';
import { problem } from '../folders/testing';
import { SourceBrowser, joinPath } from './source-browser';
import { SourceViewerDialog } from './source-viewer.dialog';
import { LISTING, SOURCE, browserApi } from './testing';

function setup(over: Parameters<typeof browserApi>[0] = {}) {
  const api = browserApi(over);
  const open = vi.fn();
  TestBed.configureTestingModule({ providers: [{ provide: MatDialog, useValue: { open } }] });
  const f = TestBed.createComponent(SourceBrowser);
  f.componentRef.setInput('source', SOURCE);
  f.componentRef.setInput('api', api);
  f.detectChanges();
  return { f, api, open, el: f.nativeElement as HTMLElement };
}

const byText = (el: HTMLElement, sel: string, re: RegExp) =>
  Array.from(el.querySelectorAll<HTMLElement>(sel)).find((x) => re.test(x.textContent ?? ''))!;

describe('joinPath', () => {
  it('concatène sans séparateur initial', () => {
    expect(joinPath('', 'a')).toBe('a');
    expect(joinPath('a', 'b')).toBe('a/b');
  });
});

describe('SourceBrowser', () => {
  it('liste le contenu : dossier, taille, aperçu seulement si possible, téléchargement', async () => {
    const { f, api, el } = setup();
    await flush(f);
    expect(api.listing).toHaveBeenCalledWith('s1', '');
    const rows = el.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(4);
    expect(rows[1]!.textContent).toContain('2,0 Ko');
    expect(rows[3]!.textContent).toContain('3,0 Mo');
    expect(rows[3]!.textContent).not.toContain('Aperçu');
    expect(rows[1]!.querySelector('a')?.getAttribute('href')).toBe('/c/s1/plage.jpg');
    expect(rows[0]!.querySelector('a')).toBeNull();
  });

  it('navigue dans un sous-dossier puis remonte par le fil d’Ariane', async () => {
    const { f, api, el } = setup();
    await flush(f);
    byText(el, 'tbody button', /vacances/).click();
    await flush(f);
    expect(api.listing).toHaveBeenLastCalledWith('s1', 'vacances');
    expect(el.querySelector('nav')?.textContent).toContain('vacances');
    byText(el, 'nav button', /Photos/).click();
    await flush(f);
    expect(api.listing).toHaveBeenLastCalledWith('s1', '');
    byText(el, 'tbody button', /vacances/).click();
    await flush(f);
    byText(el, 'nav button', /vacances/).click();
    await flush(f);
    expect(api.listing).toHaveBeenLastCalledWith('s1', 'vacances');
  });

  it('galerie : miniatures paresseuses des seules images, dossiers navigables', async () => {
    const { f, api, el } = setup();
    await flush(f);
    byText(el, 'button', /galerie/).click();
    await flush(f);
    const imgs = el.querySelectorAll('img');
    expect(imgs).toHaveLength(1);
    expect(imgs[0]!.getAttribute('src')).toBe('/t/s1/plage.jpg');
    expect(imgs[0]!.getAttribute('loading')).toBe('lazy');
    expect(el.querySelector('[aria-pressed="true"]')).not.toBeNull();
    byText(el, '.tile', /vacances/).click();
    await flush(f);
    expect(api.listing).toHaveBeenLastCalledWith('s1', 'vacances');
    byText(el, 'button', /liste/).click();
    await flush(f);
    expect(el.querySelector('table')).not.toBeNull();
  });

  it('ouvre la visionneuse sur les fichiers consultables du dossier courant', async () => {
    const { f, open, el } = setup();
    await flush(f);
    byText(el, 'tbody button', /Aperçu de notes\.txt/).click();
    expect(open).toHaveBeenCalledTimes(1);
    const [cmp, cfg] = open.mock.calls[0]!;
    expect(cmp).toBe(SourceViewerDialog);
    expect(cfg.data.index).toBe(1);
    expect(cfg.data.items.map((i: { path: string }) => i.path)).toEqual(['plage.jpg', 'notes.txt']);
  });

  it('galerie : une image ouvre la visionneuse, un fichier non consultable ne fait rien', async () => {
    const { f, open, el } = setup();
    await flush(f);
    byText(el, 'button', /galerie/).click();
    await flush(f);
    byText(el, '.tile', /plage/).click();
    expect(open).toHaveBeenCalledTimes(1);
    byText(el, '.tile', /archive/).click();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('dossier vide et liste tronquée', async () => {
    const empty = setup({ listing: vi.fn().mockResolvedValue({ ...LISTING, entries: [] }) });
    await flush(empty.f);
    expect(empty.el.textContent).toContain('Ce dossier est vide');
    TestBed.resetTestingModule();
    const t = setup({ listing: vi.fn().mockResolvedValue({ ...LISTING, truncated: true }) });
    await flush(t.f);
    expect(t.el.textContent).toContain('seuls les premiers éléments');
  });

  it('agent indisponible : message du serveur et nouvelle tentative', async () => {
    const listing = vi
      .fn()
      .mockRejectedValueOnce(problem('agent_unavailable', 'L’agent « A » est indisponible.'))
      .mockResolvedValue(LISTING);
    const { f, el } = setup({ listing });
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('indisponible');
    byText(el, 'button', /Réessayer/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelectorAll('tbody tr')).toHaveLength(4);
  });

  it('ignore une réponse périmée après un changement de dossier', async () => {
    let release!: (l: typeof LISTING) => void;
    const slow = new Promise<typeof LISTING>((r) => (release = r));
    const listing = vi
      .fn()
      .mockResolvedValueOnce(LISTING)
      .mockReturnValueOnce(slow)
      .mockResolvedValue({ ...LISTING, entries: [LISTING.entries[2]!] });
    const { f, el } = setup({ listing });
    await flush(f);
    byText(el, 'tbody button', /vacances/).click();
    f.detectChanges();
    byText(el, 'nav button', /Photos/).click();
    await flush(f);
    release(LISTING);
    await flush(f);
    expect(el.querySelectorAll('tbody tr')).toHaveLength(1);
  });

  it('ignore aussi une erreur périmée', async () => {
    let fail!: (e: unknown) => void;
    const slow = new Promise<never>((_r, j) => (fail = j));
    const listing = vi
      .fn()
      .mockResolvedValueOnce(LISTING)
      .mockReturnValueOnce(slow)
      .mockResolvedValue(LISTING);
    const { f, el } = setup({ listing });
    await flush(f);
    byText(el, 'tbody button', /vacances/).click();
    f.detectChanges();
    byText(el, 'nav button', /Photos/).click();
    await flush(f);
    fail(problem('x', 'Périmée.'));
    await flush(f);
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('n’ouvre rien si le fichier a disparu de la liste', async () => {
    const { f, open } = setup();
    await flush(f);
    const inst = f.componentInstance as unknown as { view: (e: unknown) => void };
    inst.view({ ...LISTING.entries[1]!, name: 'fantome.jpg' });
    expect(open).not.toHaveBeenCalled();
  });
});
