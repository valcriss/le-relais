import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Marked, type Tokens } from 'marked';

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Markdown restitué sans HTML brut ni ressource externe : le HTML saisi est affiché comme du texte, les
 * images deviennent de simples liens (aucune requête automatique vers un tiers), les liens s'ouvrent sans
 * référent. Angular assainit en plus le résultat (scripts, gestionnaires d'événements, `javascript:`).
 */
const marked = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }: Tokens.HTML | Tokens.Tag) => escapeHtml(text),
    image: ({ href, text }: Tokens.Image) =>
      `<a href="${escapeHtml(href)}" rel="noopener noreferrer nofollow" target="_blank">${escapeHtml(text || href)}</a>`,
    link(
      this: { parser: { parseInline(t: Tokens.Generic[]): string } },
      { href, tokens }: Tokens.Link,
    ) {
      return `<a href="${escapeHtml(href)}" rel="noopener noreferrer nofollow" target="_blank">${this.parser.parseInline(tokens)}</a>`;
    },
  },
});

export const renderMarkdown = (source: string): string => marked.parse(source, { async: false });

@Component({
  selector: 'rl-markdown',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="md" [innerHTML]="html()"></div>`,
  styles: `
    .md {
      overflow-wrap: anywhere;
    }
    .md :first-child {
      margin-top: 0;
    }
    .md :last-child {
      margin-bottom: 0;
    }
    .md pre,
    .md code {
      font-family: var(--rl-font-mono);
    }
    .md pre {
      overflow-x: auto;
      padding: var(--rl-space-2);
      background: var(--rl-sidebar);
      border: 1px solid var(--rl-border);
      border-radius: var(--rl-radius);
    }
  `,
})
export class MarkdownComponent {
  readonly source = input.required<string>();
  protected readonly html = computed(() => renderMarkdown(this.source()));
}
