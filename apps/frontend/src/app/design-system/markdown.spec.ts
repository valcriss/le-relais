import { TestBed } from '@angular/core/testing';
import { MarkdownComponent, renderMarkdown } from './markdown';

describe('Markdown', () => {
  it('rend le Markdown courant', () => {
    const html = renderMarkdown('# Titre\n\n- a\n- b\n\n`code`');
    expect(html).toContain('<h1>Titre</h1>');
    expect(html).toContain('<li>a</li>');
    expect(html).toContain('<code>code</code>');
  });

  it('n’interprète jamais le HTML brut : il est affiché comme du texte', () => {
    const html = renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).toContain('&#60;script&#62;');
  });

  it('les images ne déclenchent aucune requête : simples liens', () => {
    const html = renderMarkdown(
      '![logo](https://tiers.example/pixel.gif) ![](https://tiers.example/x.png)',
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('>logo</a>');
    expect(html).toContain('>https://tiers.example/x.png</a>');
  });

  it('les liens s’ouvrent sans référent ni accès à la fenêtre d’origine', () => {
    const html = renderMarkdown('[site](https://exemple.test "titre") et **gras**');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('<strong>gras</strong>');
  });

  it('le composant assainit encore le résultat (javascript: neutralisé)', () => {
    const f = TestBed.createComponent(MarkdownComponent);
    f.componentRef.setInput('source', '[clic](javascript:alert(1)) texte');
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    // Angular préfixe l'adresse dangereuse par « unsafe: » : le navigateur ne l'exécute pas.
    expect(el.querySelector('a')?.getAttribute('href')).toBe('unsafe:javascript:alert(1)');
    expect(el.textContent).toContain('clic');
  });
});
