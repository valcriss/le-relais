import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AppShellComponent } from './app-shell';

describe('AppShellComponent', () => {
  function create() {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const f = TestBed.createComponent(AppShellComponent);
    f.componentRef.setInput('items', [{ label: 'Dossiers', link: '/d', icon: 'folder' }]);
    f.detectChanges();
    return f;
  }

  it('affiche la navigation principale', () => {
    const el: HTMLElement = create().nativeElement;
    expect(el.querySelector('nav[aria-label="Navigation principale"]')?.textContent).toContain(
      'Dossiers',
    );
  });

  it('le lien d’évitement place le focus sur le contenu', () => {
    const f = create();
    const el: HTMLElement = f.nativeElement;
    document.body.appendChild(el);
    (el.querySelector('.skip') as HTMLElement).click();
    expect(document.activeElement).toBe(el.querySelector('#contenu'));
    el.remove();
  });

  it('le menu mobile s’ouvre puis se ferme avec Échap', () => {
    const f = create();
    const el: HTMLElement = f.nativeElement;
    (el.querySelector('.burger') as HTMLElement).click();
    f.detectChanges();
    expect(el.querySelector('nav')?.classList).toContain('open');
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    f.detectChanges();
    expect(el.querySelector('nav')?.classList).not.toContain('open');
  });
});
