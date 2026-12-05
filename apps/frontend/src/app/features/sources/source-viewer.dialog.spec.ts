import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { SourceViewerDialog, type ViewerData } from './source-viewer.dialog';
import { LISTING, browserApi } from './testing';

function create(items: ViewerData['items'], index = 0) {
  const data: ViewerData = { api: browserApi(), sourceId: 's1', items, index };
  TestBed.configureTestingModule({ providers: [{ provide: MAT_DIALOG_DATA, useValue: data }] });
  const f = TestBed.createComponent(SourceViewerDialog);
  f.detectChanges();
  return { f, el: f.nativeElement as HTMLElement };
}

const items = (names: string[]) =>
  LISTING.entries
    .filter((e) => names.includes(e.name))
    .map((entry) => ({ entry, path: `d/${entry.name}` }));

const btn = (el: HTMLElement, re: RegExp) =>
  Array.from(el.querySelectorAll('button')).find((b) => re.test(b.textContent ?? ''))!;

describe('SourceViewerDialog', () => {
  it('image : balise img sur l’URL en ligne, téléchargement en pièce jointe', () => {
    const { el } = create(items(['plage.jpg', 'notes.txt']));
    expect(el.querySelector('img')?.getAttribute('src')).toBe('/c/s1/d/plage.jpg?inline=1');
    expect(el.querySelector('a[download]')?.getAttribute('href')).toBe('/c/s1/d/plage.jpg');
    expect(el.textContent).toContain('1 sur 2');
    expect(btn(el, /Précédent/).disabled).toBe(true);
  });

  it('navigue au bouton et aux flèches, sans dépasser les bornes', () => {
    const { f, el } = create(items(['plage.jpg', 'notes.txt']));
    btn(el, /Suivant/).click();
    f.detectChanges();
    expect(el.querySelector('iframe')).not.toBeNull();
    expect(el.textContent).toContain('2 sur 2');
    expect(btn(el, /Suivant/).disabled).toBe(true);
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    f.detectChanges();
    expect(el.textContent).toContain('2 sur 2');
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    f.detectChanges();
    expect(el.querySelector('img')).not.toBeNull();
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    f.detectChanges();
    expect(el.textContent).toContain('1 sur 2');
  });

  it('audio et vidéo utilisent les lecteurs natifs', () => {
    const base = LISTING.entries[1]!;
    const { f, el } = create([
      { entry: { ...base, name: 'a.mp3', mimeType: 'audio/mpeg' }, path: 'a.mp3' },
      { entry: { ...base, name: 'v.mp4', mimeType: 'video/mp4' }, path: 'v.mp4' },
    ]);
    expect(el.querySelector('audio')).not.toBeNull();
    btn(el, /Suivant/).click();
    f.detectChanges();
    expect(el.querySelector('video')).not.toBeNull();
  });

  it('plein écran : demande le plein écran de la scène si elle existe', () => {
    const { el } = create(items(['plage.jpg']));
    const stage = el.querySelector<HTMLElement>('.stage')!;
    stage.requestFullscreen = vi.fn().mockResolvedValue(undefined);
    btn(el, /Plein écran/).click();
    expect(stage.requestFullscreen).toHaveBeenCalled();
    stage.requestFullscreen = undefined as never;
    btn(el, /Plein écran/).click();
  });
});
