import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { JobView } from '@relais/contracts';
import { AgentsApi } from '../../core/agents-api';
import { Dialogs } from '../../core/dialogs';
import { RecipesApi } from '../../core/recipes-api';
import { button, flush, type } from '../auth/dom.testing';
import { dialogsMock, problem } from '../folders/testing';
import { RecipesSection } from './recipes-section';
import { AGENT, DESTINATION, JOB, RECIPE } from './testing';

function setup(over: Record<string, unknown> = {}, dialogs = dialogsMock(), agents = [AGENT]) {
  const api = {
    recipes: vi.fn().mockResolvedValue([RECIPE]),
    destinations: vi.fn().mockResolvedValue([DESTINATION]),
    createRecipe: vi.fn().mockResolvedValue(RECIPE),
    updateRecipe: vi.fn().mockResolvedValue(RECIPE),
    deleteRecipe: vi.fn().mockResolvedValue(undefined),
    run: vi.fn().mockResolvedValue({ ...JOB, status: 'SUCCEEDED' }),
    jobs: vi.fn().mockResolvedValue([JOB]),
    cancel: vi.fn().mockResolvedValue(JOB),
    ...over,
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: RecipesApi, useValue: api },
      { provide: AgentsApi, useValue: { agents: vi.fn().mockResolvedValue(agents) } },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(RecipesSection);
  f.componentRef.setInput('folderId', 'f1');
  f.detectChanges();
  return { f, api, el: f.nativeElement as HTMLElement };
}

function choose(el: HTMLElement, sel: string, value: string) {
  const s = el.querySelector<HTMLSelectElement>(sel)!;
  s.value = value;
  s.dispatchEvent(new Event('change'));
}
function write(el: HTMLElement, sel: string, value: string) {
  const s = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel)!;
  s.value = value;
  s.dispatchEvent(new Event('input'));
}
const submit = async (f: ReturnType<typeof setup>['f'], el: HTMLElement) => {
  el.querySelector('form')!.dispatchEvent(new Event('submit'));
  await flush(f);
};

describe('RecipesSection', () => {
  it('liste les recettes avec agent, planification et caractère perturbant', async () => {
    const { f, el } = setup();
    await flush(f);
    const row = el.querySelector('tbody tr')!;
    expect(row.textContent).toContain('Nocturne');
    expect(row.textContent).toContain('Perturbante');
    expect(row.textContent).toContain('Serveur A');
    expect(row.textContent).toContain('Toutes les 24 h');
  });

  it('affiche « Manuelle », « jamais » et un état vide', async () => {
    const manual = {
      ...RECIPE,
      disruptive: false,
      lastRunAt: null,
      definition: { ...RECIPE.definition, everyHours: null },
    };
    const { f, el } = setup({ recipes: vi.fn().mockResolvedValue([manual]) });
    await flush(f);
    expect(el.querySelector('tbody')!.textContent).toContain('Manuelle');
    expect(el.querySelector('tbody')!.textContent).toContain('jamais');
    TestBed.resetTestingModule();
    const empty = setup({ recipes: vi.fn().mockResolvedValue([]) });
    await flush(empty.f);
    expect(empty.el.textContent).toContain('Aucune recette.');
  });

  it('propose d’enrôler un agent s’il n’y en a aucun d’actif', async () => {
    const { f, el } = setup({}, dialogsMock(), []);
    await flush(f);
    expect(el.textContent).toContain('Aucun agent actif');
    expect(el.querySelector('form')).toBeNull();
  });

  it('lance une recette après confirmation (avertissement si perturbante) et affiche le journal', async () => {
    const dialogs = dialogsMock();
    const { f, api, el } = setup({}, dialogs);
    await flush(f);
    button(el, /Lancer/).click();
    await flush(f);
    expect(dialogs.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('arrête temporairement') }),
    );
    expect(api.run).toHaveBeenCalledWith('r1');
    expect(el.textContent).toContain('Exécutions de « Nocturne »');
    expect(el.textContent).toContain('Réussie');
    expect(el.textContent).toContain('2048 octets, 3 fichiers');
    expect(el.textContent).toContain('code de sortie 2');
    expect(el.textContent).toContain('boom');
  });

  it('signale la fin des exécutions pour rafraîchir les archives', async () => {
    const { f, el } = setup();
    const settled = vi.fn();
    f.componentInstance.jobsSettled.subscribe(settled);
    await flush(f);
    button(el, /Lancer/).click();
    await flush(f);
    expect(settled).toHaveBeenCalled();
  });

  it('respecte un refus de confirmation et l’abandon de la ré-authentification', async () => {
    const refuse = dialogsMock({ confirm: vi.fn().mockResolvedValue(false) });
    const a = setup({}, refuse);
    await flush(a.f);
    button(a.el, /Lancer/).click();
    await flush(a.f);
    expect(a.api.run).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const abandon = dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) });
    const b = setup({}, abandon);
    await flush(b.f);
    button(b.el, /Lancer/).click();
    await flush(b.f);
    expect(b.api.run).not.toHaveBeenCalled();
  });

  it('une recette non perturbante est lancée avec un message simple ; erreur affichée', async () => {
    const calm = { ...RECIPE, disruptive: false };
    const dialogs = dialogsMock();
    const { f, el } = setup(
      {
        recipes: vi.fn().mockResolvedValue([calm]),
        run: vi.fn().mockRejectedValue(problem('agent_busy', 'Une sauvegarde est déjà en cours.')),
      },
      dialogs,
    );
    await flush(f);
    button(el, /Lancer/).click();
    await flush(f);
    expect(dialogs.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('va s’exécuter') }),
    );
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('déjà en cours');
  });

  it('interroge l’historique tant qu’une exécution est active et permet de l’annuler', async () => {
    const running: JobView = { ...JOB, status: 'RUNNING', errorCode: null, finishedAt: null };
    const done: JobView = { ...JOB, status: 'FAILED', errorCode: 'undo_failed' };
    const jobs = vi.fn().mockResolvedValueOnce([running]).mockResolvedValue([done]);
    const ticks: (() => void)[] = [];
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 3000) ticks.push(fn);
      return 1 as never;
    }) as never);
    const clear = vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => undefined);
    const { f, api, el } = setup({ jobs });
    await flush(f);
    button(el, /Historique/).click();
    await flush(f);
    expect(el.textContent).toContain('En cours');
    expect(ticks).toHaveLength(1);
    button(el, /^\s*Annuler\s*$/).click();
    await flush(f);
    expect(api.cancel).toHaveBeenCalledWith('j1');
    ticks[0]!();
    await flush(f);
    expect(el.textContent).toContain('Échec');
    expect(el.textContent).toContain('le rétablissement d’une commande a échoué');
    expect(clear).toHaveBeenCalled();
    // Refermer l'historique.
    button(el, /Historique/).click();
    await flush(f);
    expect(el.textContent).not.toContain('Exécutions de');
    vi.restoreAllMocks();
  });

  it('affiche « annulation demandée » et les erreurs de l’annulation', async () => {
    const running: JobView = { ...JOB, status: 'QUEUED', cancelRequested: true, errorCode: null };
    vi.spyOn(globalThis, 'setInterval').mockReturnValue(1 as never);
    const { f, el } = setup({
      jobs: vi.fn().mockResolvedValue([running]),
      cancel: vi.fn().mockRejectedValue(problem('x', 'Déjà terminée.')),
    });
    await flush(f);
    button(el, /Historique/).click();
    await flush(f);
    expect(button(el, /Annulation demandée/).disabled).toBe(true);
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
    const b = setup({
      jobs: vi.fn().mockResolvedValue([{ ...running, cancelRequested: false }]),
      cancel: vi.fn().mockRejectedValue(problem('x', 'Déjà terminée.')),
    });
    vi.spyOn(globalThis, 'setInterval').mockReturnValue(1 as never);
    await flush(b.f);
    button(b.el, /Historique/).click();
    await flush(b.f);
    button(b.el, /^\s*Annuler\s*$/).click();
    await flush(b.f);
    expect(b.el.querySelector('[role="alert"]')?.textContent).toContain('Déjà terminée.');
    vi.restoreAllMocks();
  });

  it('affiche une absence d’exécution et l’échec du chargement de l’historique', async () => {
    const a = setup({ jobs: vi.fn().mockResolvedValue([]) });
    await flush(a.f);
    button(a.el, /Historique/).click();
    await flush(a.f);
    expect(a.el.textContent).toContain('Aucune exécution.');
    TestBed.resetTestingModule();
    const b = setup({ jobs: vi.fn().mockRejectedValue(problem('x', 'Indisponible.')) });
    await flush(b.f);
    button(b.el, /Historique/).click();
    await flush(b.f);
    expect(b.el.querySelector('[role="alert"]')?.textContent).toContain('Indisponible.');
  });

  it('crée une recette : étapes de fichiers et de commande, destination, options', async () => {
    const { f, api, el } = setup();
    await flush(f);
    type(el, 'input[formControlName="name"]', ' Hebdo ');
    choose(el, '#recipe-agent', 'a1');
    f.detectChanges();
    button(el, /Ajouter une étape de fichiers/).click();
    f.detectChanges();
    choose(el, '#step-res-0', 'docs');
    write(el, '#step-path-0', ' photos ');
    write(el, '#step-ex-0', '*.tmp\n\n cache \n');
    button(el, /Ajouter une commande/).click();
    f.detectChanges();
    choose(el, '#step-cmd-1', 'stop');
    f.detectChanges();
    expect(el.querySelector('#step-undo-1')).not.toBeNull();
    choose(el, '#step-undo-1', 'start');
    button(el, /Ajouter une commande/).click();
    f.detectChanges();
    choose(el, '#step-cmd-2', 'dump');
    f.detectChanges();
    expect(el.querySelector('#step-undo-2')).toBeNull();
    button(el, /Retirer l’étape 3/).click();
    f.detectChanges();
    (el.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
    type(el, 'input[formControlName="keepLast"]', '9');
    type(el, 'input[formControlName="everyHours"]', '');
    f.detectChanges();
    await submit(f, el);
    expect(api.createRecipe).toHaveBeenCalledWith('f1', {
      name: 'Hebdo',
      agentId: 'a1',
      definition: {
        steps: [
          { kind: 'files', resourceId: 'docs', path: 'photos', exclude: ['*.tmp', 'cache'] },
          { kind: 'command', commandId: 'stop', undoCommandId: 'start' },
        ],
        encrypt: false,
        destinationIds: ['d1'],
        keepLast: 9,
        everyHours: null,
        allowSharing: false,
      },
    });
  });

  it('retirer une destination cochée, et une autre sélection d’agent réinitialise l’éditeur', async () => {
    const { f, el } = setup();
    await flush(f);
    choose(el, '#recipe-agent', 'a1');
    f.detectChanges();
    const box = el.querySelector('input[type="checkbox"]') as HTMLInputElement;
    box.click();
    box.click();
    button(el, /Ajouter une étape de fichiers/).click();
    f.detectChanges();
    choose(el, '#recipe-agent', 'a1');
    f.detectChanges();
    expect(el.querySelectorAll('fieldset')).toHaveLength(0);
  });

  it('ne soumet pas un formulaire invalide ; affiche une erreur de création', async () => {
    const { f, api, el } = setup({
      createRecipe: vi.fn().mockRejectedValue(problem('validation_error', 'Définition refusée.')),
    });
    await flush(f);
    await submit(f, el);
    expect(api.createRecipe).not.toHaveBeenCalled();
    type(el, 'input[formControlName="name"]', 'X');
    choose(el, '#recipe-agent', 'a1');
    f.detectChanges();
    await submit(f, el);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Définition refusée.');
  });

  it('modifie une recette (agent non modifiable) puis annule la modification', async () => {
    const { f, api, el } = setup();
    await flush(f);
    button(el, /Modifier/).click();
    await flush(f);
    expect(el.textContent).toContain('Modifier la recette');
    expect((el.querySelector('#recipe-agent') as HTMLSelectElement).disabled).toBe(true);
    expect((el.querySelector('#step-path-0') as HTMLInputElement).value).toBe('photos');
    expect((el.querySelector('#step-ex-0') as HTMLTextAreaElement).value).toBe('*.tmp');
    type(el, 'input[formControlName="name"]', 'Renommée');
    await submit(f, el);
    expect(api.updateRecipe).toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({
        name: 'Renommée',
        definition: expect.objectContaining({ keepLast: 5, everyHours: 24 }),
      }),
    );
    button(el, /Modifier/).click();
    await flush(f);
    button(el, /Annuler la modification/).click();
    await flush(f);
    expect(el.textContent).toContain('Nouvelle recette');
  });

  it('supprime une recette après confirmation et affiche un refus', async () => {
    const dialogs = dialogsMock({
      confirm: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
    });
    const { f, api, el } = setup(
      {
        deleteRecipe: vi
          .fn()
          .mockRejectedValueOnce(problem('recipe_has_archives', 'Supprimez d’abord les archives.'))
          .mockResolvedValue(undefined),
      },
      dialogs,
    );
    await flush(f);
    button(el, /Supprimer/).click();
    await flush(f);
    expect(api.deleteRecipe).not.toHaveBeenCalled();
    button(el, /Supprimer/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Supprimez d’abord');
    button(el, /Historique/).click();
    await flush(f);
    button(el, /Supprimer/).click();
    await flush(f);
    expect(api.deleteRecipe).toHaveBeenCalledTimes(2);
    expect(el.textContent).not.toContain('Exécutions de');
  });

  it('affiche l’échec du chargement', async () => {
    const { f, el } = setup({
      recipes: vi.fn().mockRejectedValue(problem('x', 'Chargement impossible.')),
    });
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Chargement impossible.');
  });
});
