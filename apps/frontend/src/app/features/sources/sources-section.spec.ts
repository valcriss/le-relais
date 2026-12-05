import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AgentsApi } from '../../core/agents-api';
import { Dialogs } from '../../core/dialogs';
import { button, flush, type } from '../auth/dom.testing';
import { dialogsMock, problem } from '../folders/testing';
import { SourcesSection } from './sources-section';
import { AGENT, LISTING, SOURCE } from './testing';

function setup(over: Record<string, unknown> = {}, dialogs = dialogsMock()) {
  const api = {
    sources: vi.fn().mockResolvedValue([SOURCE]),
    agents: vi.fn().mockResolvedValue([AGENT]),
    createSource: vi.fn().mockResolvedValue(SOURCE),
    deleteSource: vi.fn().mockResolvedValue(undefined),
    listing: vi.fn().mockResolvedValue(LISTING),
    contentUrl: vi.fn(() => '/c'),
    thumbUrl: vi.fn(() => '/t'),
    ...over,
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AgentsApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(SourcesSection);
  f.componentRef.setInput('folderId', 'r1');
  f.detectChanges();
  return { f, api, el: f.nativeElement as HTMLElement };
}

function choose(el: HTMLElement, sel: string, value: string) {
  const s = el.querySelector<HTMLSelectElement>(sel)!;
  s.value = value;
  s.dispatchEvent(new Event('change'));
}

async function fill(f: ReturnType<typeof setup>['f'], el: HTMLElement) {
  type(el, 'input[formControlName="name"]', ' Archives ');
  choose(el, '#source-agent', 'a1');
  f.detectChanges();
  choose(el, '#source-resource', 'media');
  f.detectChanges();
}

const submit = async (f: ReturnType<typeof setup>['f'], el: HTMLElement) => {
  el.querySelector('form')!.dispatchEvent(new Event('submit'));
  await flush(f);
};

describe('SourcesSection', () => {
  it('liste les sources avec agent, ressource, sous-dossier et état', async () => {
    const { f, el } = setup();
    await flush(f);
    const row = el.querySelector('tbody tr')!;
    expect(row.textContent).toContain('Photos');
    expect(row.textContent).toContain('Serveur A · Médias');
    expect(row.textContent).toContain('famille');
    expect(row.textContent).toContain('En ligne');
  });

  it('une source sans sous-dossier n’affiche pas de chemin', async () => {
    const { f, el } = setup({
      sources: vi.fn().mockResolvedValue([{ ...SOURCE, subPath: '' }]),
    });
    await flush(f);
    expect(el.querySelector('tbody tr')!.textContent).not.toContain(' / ');
  });

  it('aucune source ni agent utilisable : messages explicites', async () => {
    const { f, el } = setup({
      sources: vi.fn().mockResolvedValue([]),
      agents: vi.fn().mockResolvedValue([{ ...AGENT, status: 'revoked' }]),
    });
    await flush(f);
    expect(el.textContent).toContain('Aucune source de fichiers');
    expect(el.textContent).toContain('Aucun agent actif');
    expect(el.querySelector('a[href="/agents"]')).not.toBeNull();
  });

  it('parcourir ouvre puis referme le navigateur', async () => {
    const { f, api, el } = setup();
    await flush(f);
    button(el, /Parcourir/).click();
    await flush(f);
    expect(api.listing).toHaveBeenCalledWith('s1', '');
    expect(el.querySelector('rl-source-browser')).not.toBeNull();
    button(el, /Parcourir/).click();
    await flush(f);
    expect(el.querySelector('rl-source-browser')).toBeNull();
  });

  it('ajoute une source : ressources de l’agent choisi, sous-dossier facultatif', async () => {
    const { f, api, el } = setup();
    await flush(f);
    expect(el.querySelector('form button[type="submit"]')?.hasAttribute('disabled')).toBe(true);
    await fill(f, el);
    type(el, 'input[formControlName="subPath"]', ' 2026 ');
    await submit(f, el);
    expect(api.createSource).toHaveBeenCalledWith('r1', {
      name: 'Archives',
      agentId: 'a1',
      resourceId: 'media',
      subPath: '2026',
    });
  });

  it('sans sous-dossier la clé est omise ; formulaire invalide ignoré', async () => {
    const { f, api, el } = setup();
    await flush(f);
    await submit(f, el);
    expect(api.createSource).not.toHaveBeenCalled();
    await fill(f, el);
    await submit(f, el);
    expect(api.createSource).toHaveBeenCalledWith('r1', {
      name: 'Archives',
      agentId: 'a1',
      resourceId: 'media',
    });
  });

  it('changer d’agent réinitialise la ressource', async () => {
    const { f, el } = setup();
    await flush(f);
    await fill(f, el);
    choose(el, '#source-agent', '');
    f.detectChanges();
    expect(el.querySelector<HTMLSelectElement>('#source-resource')!.value).toBe('');
    expect(el.querySelectorAll('#source-resource option')).toHaveLength(1);
  });

  it('erreur de création affichée', async () => {
    const { f, el } = setup({ createSource: vi.fn().mockRejectedValue(problem('x', 'Refusé.')) });
    await flush(f);
    await fill(f, el);
    await submit(f, el);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Refusé.');
  });

  it('retire une source après confirmation et referme son navigateur', async () => {
    const { f, api, el } = setup();
    await flush(f);
    button(el, /Parcourir/).click();
    await flush(f);
    button(el, /Retirer/).click();
    await flush(f);
    expect(api.deleteSource).toHaveBeenCalledWith('s1');
    expect(el.querySelector('rl-source-browser')).toBeNull();
  });

  it('retire une autre source sans fermer le navigateur ouvert ; refus de confirmation', async () => {
    const other = { ...SOURCE, id: 's2', name: 'Autre' };
    const dialogs = dialogsMock({
      confirm: vi.fn().mockResolvedValue(true).mockResolvedValueOnce(false),
    });
    const { f, api, el } = setup({ sources: vi.fn().mockResolvedValue([SOURCE, other]) }, dialogs);
    await flush(f);
    button(el, /Parcourir Photos/).click();
    await flush(f);
    button(el, /Retirer Autre/).click();
    await flush(f);
    expect(api.deleteSource).not.toHaveBeenCalled();
    button(el, /Retirer Autre/).click();
    await flush(f);
    expect(api.deleteSource).toHaveBeenCalledWith('s2');
    expect(el.querySelector('rl-source-browser')).not.toBeNull();
  });

  it('erreurs de chargement et de suppression affichées', async () => {
    const bad = setup({ sources: vi.fn().mockRejectedValue(problem('x', 'Chargement raté.')) });
    await flush(bad.f);
    expect(bad.el.querySelector('[role="alert"]')?.textContent).toContain('Chargement raté.');
    TestBed.resetTestingModule();
    const { f, el } = setup({
      deleteSource: vi.fn().mockRejectedValue(problem('x', 'Suppression ratée.')),
    });
    await flush(f);
    button(el, /Retirer/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Suppression ratée.');
  });
});
