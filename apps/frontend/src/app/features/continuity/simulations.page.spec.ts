import { TestBed } from '@angular/core/testing';
import { ContinuityApi } from '../../core/continuity-api';
import { Dialogs } from '../../core/dialogs';
import { button, flush, type } from '../auth/dom.testing';
import { SimulationsPage } from './simulations.page';
import { SIM, SIM_SUMMARY, continuityApi, dialogsMock, problem } from './testing';

function setup(over: Parameters<typeof continuityApi>[0] = {}, dialogs = dialogsMock()) {
  const api = continuityApi(over);
  TestBed.configureTestingModule({
    providers: [
      { provide: ContinuityApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(SimulationsPage);
  f.detectChanges();
  return { f, api, dialogs, el: f.nativeElement as HTMLElement };
}

describe('SimulationsPage', () => {
  it('liste vide : invite à ajouter une adresse de test', async () => {
    const { f, el } = setup({ simulations: vi.fn().mockResolvedValue([]) });
    await flush(f);
    expect(el.textContent).toContain('Aucune simulation');
    expect(el.textContent).toContain('[SIMULATION]');
  });

  it('crée une simulation puis affiche journal, destinataires autorisés et messages', async () => {
    const { f, api, el } = setup();
    await flush(f);
    type(el, 'input[formcontrolname="nDays"]', '10');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.createSimulation).toHaveBeenCalledWith(10, 2);
    expect(el.textContent).toContain('Simulation créée');
    expect(el.textContent).toContain('boite-test@exemple.test');
    expect(el.textContent).toContain('proprietaire@exemple.test');
  });

  it('valeurs invalides refusées localement', async () => {
    const { f, api, el } = setup();
    await flush(f);
    type(el, 'input[formcontrolname="xDays"]', '0');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.createSimulation).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Vérifiez');
  });

  it('ouvre une simulation de la liste et pilote le temps virtuel', async () => {
    const { f, api, el } = setup();
    await flush(f);
    button(el, /Veille/).click();
    await flush(f);
    expect(api.simulation).toHaveBeenCalledWith('s1');
    button(el, /Avancer jusqu’à la prochaine échéance/).click();
    await flush(f);
    expect(api.advanceSimulation).toHaveBeenCalledWith('s1', { toNextDeadline: true });
    expect(el.textContent).toContain('Confirmation demandée');
    button(el, /Avancer d’un jour/).click();
    await flush(f);
    expect(api.advanceSimulation).toHaveBeenCalledWith('s1', { days: 1 });
    button(el, /Simuler ma confirmation/).click();
    await flush(f);
    expect(api.confirmSimulation).toHaveBeenCalledWith('s1');
  });

  it('annulation après confirmation ; simulation annulée : plus d’actions', async () => {
    const { f, api, dialogs, el } = setup();
    await flush(f);
    button(el, /Veille/).click();
    await flush(f);
    (dialogs.confirm as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false);
    button(el, /Annuler la simulation/).click();
    await flush(f);
    expect(api.cancelSimulation).not.toHaveBeenCalled();
    button(el, /Annuler la simulation/).click();
    await flush(f);
    expect(api.cancelSimulation).toHaveBeenCalledWith('s1');
    expect(() => button(el, /Avancer d’un jour/)).toThrow();
  });

  it('journal et messages vides ; statuts terminés et annulés dans la liste', async () => {
    const { f, el } = setup({
      simulations: vi
        .fn()
        .mockResolvedValue([
          SIM_SUMMARY,
          { ...SIM_SUMMARY, id: 's2', status: 'CANCELLED' },
          { ...SIM_SUMMARY, id: 's3', status: 'COMPLETED' },
        ]),
      simulation: vi.fn().mockResolvedValue({ ...SIM, events: [], deliveries: [] }),
    });
    await flush(f);
    expect(el.textContent).toContain('Annulée');
    expect(el.textContent).toContain('Terminée');
    button(el, /Veille/).click();
    await flush(f);
    expect(el.textContent).toContain('Aucun événement');
    expect(el.textContent).toContain('Aucun message envoyé');
  });

  it('erreurs d’API affichées (adresse de test absente)', async () => {
    const { f, el } = setup({
      createSimulation: vi
        .fn()
        .mockRejectedValue(problem('no_test_address', 'Ajoutez une adresse de test.')),
    });
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('adresse de test');
  });
});
