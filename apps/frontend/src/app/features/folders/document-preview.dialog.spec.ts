import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import type { DocumentSummary } from '@relais/contracts';
import { FoldersApi } from '../../core/folders-api';
import { flush } from '../auth/dom.testing';
import { DocumentPreviewDialog } from './document-preview.dialog';
import { DOCUMENT, foldersApi, problem } from './testing';

function setup(mimeType: string, over: Parameters<typeof foldersApi>[0] = {}) {
  const api = foldersApi(over);
  const data: DocumentSummary = { ...DOCUMENT, mimeType };
  TestBed.configureTestingModule({
    providers: [
      { provide: FoldersApi, useValue: api },
      { provide: MAT_DIALOG_DATA, useValue: data },
    ],
  });
  const f = TestBed.createComponent(DocumentPreviewDialog);
  f.detectChanges();
  return { f, api, el: f.nativeElement as HTMLElement };
}

describe('DocumentPreviewDialog', () => {
  it.each([
    ['image/png', 'img'],
    ['application/pdf', 'iframe'],
    ['audio/mpeg', 'audio'],
    ['video/mp4', 'video'],
  ])('%s : élément intégré %s, sans lecture du contenu en texte', async (mime, tag) => {
    const { f, api, el } = setup(mime);
    await flush(f);
    expect(el.querySelector(tag)).not.toBeNull();
    expect(api.documentText).not.toHaveBeenCalled();
    expect(el.querySelector('a[download]')?.getAttribute('href')).toBe(
      '/api/v1/documents/d1/content',
    );
  });

  it('les médias pointent sur l’aperçu en ligne de notre API', async () => {
    const { f, el } = setup('image/png');
    await flush(f);
    expect(el.querySelector('img')?.getAttribute('src')).toBe(
      '/api/v1/documents/d1/content?inline=1',
    );
    expect(el.querySelector('img')?.getAttribute('alt')).toContain('Contrat.pdf');
  });

  it('texte brut : affiché tel quel, sans interprétation HTML', async () => {
    const { f, el } = setup('text/plain', {
      documentText: vi.fn().mockResolvedValue('<b>brut</b>'),
    });
    await flush(f);
    expect(el.querySelector('pre')?.textContent).toBe('<b>brut</b>');
    expect(el.querySelector('pre b')).toBeNull();
  });

  it('Markdown : rendu sécurisé', async () => {
    const { f, el } = setup('text/markdown', {
      documentText: vi.fn().mockResolvedValue('# Titre\n\n<script>x</script>'),
    });
    await flush(f);
    expect(el.querySelector('rl-markdown h1')?.textContent).toBe('Titre');
    expect(el.querySelector('script')).toBeNull();
  });

  it('échec de lecture du texte : message d’erreur', async () => {
    const { f, el } = setup('text/plain', {
      documentText: vi.fn().mockRejectedValue(problem('x', 'Lecture impossible.')),
    });
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Lecture impossible.');
  });
});
