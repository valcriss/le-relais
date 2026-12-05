import { TestBed } from '@angular/core/testing';
import { ContinuityApi } from '../../core/continuity-api';
import { Dialogs } from '../../core/dialogs';
import { button, flush, type } from '../auth/dom.testing';
import { ContinuityPage } from './continuity.page';
import { STATUS, continuityApi, dialogsMock, problem } from './testing';

function setup(over: Parameters<typeof continuityApi>[0] = {}, dialogs = dialogsMock()) {
  const api = continuityApi(over);
  TestBed.configureTestingModule({
    providers: [
      { provide: ContinuityApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(ContinuityPage);
  f.detectChanges();
  return { f, api, dialogs, el: f.nativeElement as HTMLElement };
}

describe('ContinuityPage', () => {
  it('affiche l’état, les dates dans le fuseau du plan et les réglages', async () => {
    const { f, el } = setup();
    await flush(f);
    expect(el.textContent).toContain('Veille');
    expect(el.textContent).toContain('1 décembre 2026');
    expect(el.querySelector<HTMLInputElement>('input[formcontrolname="nDays"]')?.value).toBe('30');
  });

  it('plan non armé : arme avec confirmation de réauthentification', async () => {
    const { f, api, dialogs, el } = setup({
      status: vi.fn().mockResolvedValue({ ...STATUS, armed: false }),
    });
    await flush(f);
    expect(el.textContent).toContain('Plan non armé');
    button(el, /Armer le plan/).click();
    await flush(f);
    expect(dialogs.withReauth).toHaveBeenCalled();
    expect(api.arm).toHaveBeenCalled();
    expect(el.querySelector('[role="status"]')?.textContent).toContain('armé');
  });

  it('armement impossible sans courrier : bouton désactivé et alerte', async () => {
    const { f, el } = setup({
      status: vi.fn().mockResolvedValue({ ...STATUS, armed: false, mailEnabled: false }),
    });
    await flush(f);
    expect(button(el, /Armer le plan/).disabled).toBe(true);
    expect(el.textContent).toContain('Aucun serveur SMTP');
  });

  it.each([
    [/Désarmer/, 'disarm'],
    [/Confirmer ma présence/, 'confirm'],
    [/Démarrer une maintenance/, 'startMaintenance'],
  ])('action %s', async (label, method) => {
    const { f, api, el } = setup();
    await flush(f);
    button(el, label).click();
    await flush(f);
    expect(api[method as 'arm']).toHaveBeenCalled();
  });

  it('maintenance en cours : bouton de fin, aucune nouvelle maintenance', async () => {
    const { f, api, el } = setup({
      status: vi
        .fn()
        .mockResolvedValue({ ...STATUS, maintenanceStartedAt: '2026-12-02T08:00:00.000Z' }),
    });
    await flush(f);
    expect(el.textContent).toContain('Maintenance en cours');
    expect(() => button(el, /Démarrer une maintenance/)).toThrow();
    button(el, /Terminer la maintenance/).click();
    await flush(f);
    expect(api.endMaintenance).toHaveBeenCalled();
  });

  it('scheduler bloqué : proposition de déblocage', async () => {
    const { f, api, el } = setup({
      status: vi.fn().mockResolvedValue({ ...STATUS, schedulerBlocked: true, spamCheckDue: true }),
    });
    await flush(f);
    expect(el.textContent).toContain('Scheduler bloqué');
    expect(el.textContent).toContain('Indésirables');
    button(el, /Débloquer le scheduler/).click();
    await flush(f);
    expect(api.unblockScheduler).toHaveBeenCalled();
  });

  it('continuité active : reprise du contrôle après confirmation explicite', async () => {
    const active = {
      ...STATUS,
      state: 'CONTINUITY_ACTIVE',
      activation: { id: 'x', activatedAt: '2026-12-05T08:00:00.000Z' },
    };
    const { f, api, dialogs, el } = setup({ status: vi.fn().mockResolvedValue(active) });
    await flush(f);
    expect(el.textContent).toContain('La continuité est active');
    expect(() => button(el, /Confirmer ma présence/)).toThrow();
    (dialogs.confirm as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false);
    button(el, /Reprendre le contrôle/).click();
    await flush(f);
    expect(api.takeover).not.toHaveBeenCalled();
    button(el, /Reprendre le contrôle/).click();
    await flush(f);
    expect(api.takeover).toHaveBeenCalled();
  });

  it('réauthentification annulée : aucune confirmation affichée', async () => {
    const { f, api, el } = setup(
      {},
      dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) }),
    );
    await flush(f);
    button(el, /Désarmer/).click();
    await flush(f);
    expect(api.disarm).not.toHaveBeenCalled();
    expect(el.querySelector('[role="status"]')).toBeNull();
  });

  it('enregistre les réglages ; valeurs invalides refusées localement', async () => {
    const { f, api, el } = setup();
    await flush(f);
    type(el, 'input[formcontrolname="nDays"]', '0');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.saveSettings).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Vérifiez');
    type(el, 'input[formcontrolname="nDays"]', '40');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ nDays: 40, xDays: 7 }));
  });

  it('erreurs de chargement et d’action affichées', async () => {
    const bad = setup({ status: vi.fn().mockRejectedValue(problem('x', 'Indisponible.')) });
    await flush(bad.f);
    expect(bad.el.querySelector('[role="alert"]')?.textContent).toContain('Indisponible.');
    TestBed.resetTestingModule();
    const { f, el } = setup({ disarm: vi.fn().mockRejectedValue(problem('x', 'Refusé.')) });
    await flush(f);
    button(el, /Désarmer/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Refusé.');
  });
});
