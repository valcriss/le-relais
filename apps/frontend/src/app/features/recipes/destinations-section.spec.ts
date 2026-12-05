import { TestBed } from '@angular/core/testing';
import { AgentsApi } from '../../core/agents-api';
import { Dialogs } from '../../core/dialogs';
import { RecipesApi } from '../../core/recipes-api';
import { button, flush, type } from '../auth/dom.testing';
import { dialogsMock, problem } from '../folders/testing';
import { DestinationsSection } from './destinations-section';
import { AGENT, DESTINATION } from './testing';

function setup(over: Record<string, unknown> = {}, dialogs = dialogsMock()) {
  const api = {
    destinations: vi.fn().mockResolvedValue([DESTINATION]),
    createDestination: vi.fn().mockResolvedValue(DESTINATION),
    deleteDestination: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
  const agents = { agents: vi.fn().mockResolvedValue([AGENT]) };
  TestBed.configureTestingModule({
    providers: [
      { provide: RecipesApi, useValue: api },
      { provide: AgentsApi, useValue: agents },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(DestinationsSection);
  f.detectChanges();
  return { f, api, el: f.nativeElement as HTMLElement };
}

function choose(el: HTMLElement, sel: string, value: string) {
  const s = el.querySelector<HTMLSelectElement>(sel)!;
  s.value = value;
  s.dispatchEvent(new Event('change'));
}

describe('DestinationsSection', () => {
  it('liste les destinations et ajoute une destination d’archives d’un agent', async () => {
    const { f, api, el } = setup();
    await flush(f);
    expect(el.textContent).toContain('Coffre local');
    type(el, 'input[formControlName="name"]', ' Disque externe ');
    choose(el, '#dest-agent', 'a1');
    f.detectChanges();
    // Seules les ressources « archives » sont proposées.
    expect(
      Array.from(el.querySelectorAll('#dest-resource option')).map((o) => o.textContent),
    ).toEqual(['Choisir…', 'Coffre']);
    choose(el, '#dest-resource', 'coffre');
    f.detectChanges();
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.createDestination).toHaveBeenCalledWith({
      name: 'Disque externe',
      agentId: 'a1',
      resourceId: 'coffre',
    });
  });

  it('ne soumet pas un formulaire incomplet', async () => {
    const { f, api, el } = setup();
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.createDestination).not.toHaveBeenCalled();
  });

  it('retire une destination après confirmation, et respecte un refus', async () => {
    const dialogs = dialogsMock({
      confirm: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
    });
    const { f, api, el } = setup({}, dialogs);
    await flush(f);
    button(el, /Retirer/).click();
    await flush(f);
    expect(api.deleteDestination).not.toHaveBeenCalled();
    button(el, /Retirer/).click();
    await flush(f);
    expect(api.deleteDestination).toHaveBeenCalledWith('d1');
  });

  it('affiche les erreurs du serveur', async () => {
    const { f, el } = setup({
      destinations: vi.fn().mockRejectedValue(problem('x', 'Indisponible.')),
    });
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Indisponible.');
  });

  it('affiche l’échec d’un ajout et d’un retrait', async () => {
    const { f, el } = setup({
      createDestination: vi.fn().mockRejectedValue(problem('x', 'Refusé.')),
      deleteDestination: vi.fn().mockRejectedValue(problem('x', 'En cours d’usage.')),
    });
    await flush(f);
    button(el, /Retirer/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('En cours d’usage.');
    type(el, 'input[formControlName="name"]', 'X');
    choose(el, '#dest-agent', 'a1');
    f.detectChanges();
    choose(el, '#dest-resource', 'coffre');
    f.detectChanges();
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Refusé.');
  });
});
