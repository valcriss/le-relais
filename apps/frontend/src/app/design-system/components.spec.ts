import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BreadcrumbsComponent } from './breadcrumbs';
import { CalloutComponent } from './callout';
import { EmptyStateComponent } from './empty-state';
import { IconComponent } from './icon';
import { LogoComponent } from './logo';
import { PageHeaderComponent } from './page-header';
import { StatusBadgeComponent } from './status-badge';
import { ThemeToggleComponent } from './theme-toggle';
import { ThemeService } from './theme.service';

@Component({
  imports: [
    StatusBadgeComponent,
    CalloutComponent,
    EmptyStateComponent,
    PageHeaderComponent,
    LogoComponent,
  ],
  template: `
    <rl-status-badge kind="danger">Périmé</rl-status-badge>
    <rl-callout kind="warning" title="Attention">Texte</rl-callout>
    <rl-empty-state title="Rien ici" message="Aucun élément" />
    <rl-page-header
      title="Titre"
      subtitle="Sous-titre"
      [crumbs]="[{ label: 'A', link: '/a' }, { label: 'B' }]"
    />
    <rl-logo [withText]="false" />
  `,
})
class HostComponent {}

describe('composants du design system', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

  it('le badge de statut affiche une icône et un texte, jamais la couleur seule', () => {
    const f = TestBed.createComponent(HostComponent);
    f.detectChanges();
    const b = f.nativeElement.querySelector('rl-status-badge') as HTMLElement;
    expect(b.className).toContain('kind-danger');
    expect(b.querySelector('svg')).not.toBeNull();
    expect(b.textContent).toContain('Périmé');
  });

  it("l'encadré est annoncé comme une note avec son titre", () => {
    const f = TestBed.createComponent(HostComponent);
    f.detectChanges();
    const c = f.nativeElement.querySelector('rl-callout') as HTMLElement;
    expect(c.getAttribute('role')).toBe('note');
    expect(c.textContent).toContain('Attention');
  });

  it("l'état vide, le logo sans texte et l'en-tête de page se rendent", () => {
    const f = TestBed.createComponent(HostComponent);
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('rl-empty-state')?.textContent).toContain('Aucun élément');
    expect(el.querySelector('rl-logo .name')).toBeNull();
    expect(el.querySelector('rl-page-header h1')?.textContent).toBe('Titre');
  });

  it("le fil d'Ariane marque la page courante et ne lie pas le dernier élément", () => {
    const f = TestBed.createComponent(HostComponent);
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelectorAll('rl-breadcrumbs a').length).toBe(1);
    expect(el.querySelector('rl-breadcrumbs [aria-current="page"]')?.textContent).toBe('B');
  });

  it('le logo avec texte affiche le nom', () => {
    const f = TestBed.createComponent(LogoComponent);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Le Relais');
  });

  it("l'icône est décorative", () => {
    const f = TestBed.createComponent(IconComponent);
    f.componentRef.setInput('name', 'folder');
    f.detectChanges();
    expect(f.nativeElement.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('le fil de navigation seul se rend', () => {
    const f = TestBed.createComponent(BreadcrumbsComponent);
    f.componentRef.setInput('items', [{ label: 'Seul' }]);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Seul');
  });

  it('le sélecteur de thème change la préférence', () => {
    const f = TestBed.createComponent(ThemeToggleComponent);
    f.detectChanges();
    const btn = f.nativeElement.querySelector(
      'button[aria-label="Thème sombre"]',
    ) as HTMLButtonElement;
    btn.click();
    expect(TestBed.inject(ThemeService).preference()).toBe('dark');
  });
});
