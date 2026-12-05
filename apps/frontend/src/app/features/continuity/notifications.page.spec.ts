import { TestBed } from '@angular/core/testing';
import { ContinuityApi } from '../../core/continuity-api';
import { Dialogs } from '../../core/dialogs';
import { button, flush, type } from '../auth/dom.testing';
import { NotificationsPage } from './notifications.page';
import { DELIVERY, DIAGNOSTICS, continuityApi, dialogsMock, problem } from './testing';

function setup(over: Parameters<typeof continuityApi>[0] = {}, dialogs = dialogsMock()) {
  const api = continuityApi(over);
  TestBed.configureTestingModule({
    providers: [
      { provide: ContinuityApi, useValue: api },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(NotificationsPage);
  f.detectChanges();
  return { f, api, dialogs, el: f.nativeElement as HTMLElement };
}
const change = (el: Element, value: string) => {
  (el as HTMLSelectElement).value = value;
  el.dispatchEvent(new Event('change'));
};
const submitOf = (el: HTMLElement, n: number) =>
  el.querySelectorAll('form')[n]!.dispatchEvent(new Event('submit'));

describe('NotificationsPage', () => {
  it('liste adresses, historique, diagnostic et modèles', async () => {
    const { f, el } = setup();
    await flush(f);
    expect(el.textContent).toContain('boite-test@exemple.test — vérifiée');
    expect(el.textContent).toContain('autre@exemple.test — à vérifier');
    expect(el.textContent).toContain('Accepté par le serveur SMTP');
    expect(el.textContent).toContain('SPF : présent');
    expect(el.textContent).toContain('DMARC : absent');
    expect(el.textContent).toContain('mailpit:1025');
    expect(el.textContent).toContain('ne prouve pas la réception');
    expect(el.querySelector('#tpl')?.textContent).toContain('Première relance (personnalisé)');
  });

  it('diagnostic sans DNS ni SMTP', async () => {
    const { f, el } = setup({
      diagnostics: vi.fn().mockResolvedValue({
        ...DIAGNOSTICS,
        mailEnabled: false,
        smtp: null,
        fromDomain: null,
        spf: null,
        dmarc: null,
      }),
    });
    await flush(f);
    expect(el.textContent).toContain('aucun SMTP configuré');
    expect(el.textContent).toContain('SPF : non vérifié');
    expect(el.textContent).toContain('inconnu');
  });

  it('ajoute une adresse de test ; adresse invalide refusée localement', async () => {
    const { f, api, el } = setup();
    await flush(f);
    type(el, 'input[type="email"]', 'pas-une-adresse');
    submitOf(el, 0);
    await flush(f);
    expect(api.addTestAddress).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('valide');
    type(el, 'input[type="email"]', ' nouvelle@exemple.test ');
    submitOf(el, 0);
    await flush(f);
    expect(api.addTestAddress).toHaveBeenCalledWith('nouvelle@exemple.test');
    expect(el.querySelector('[role="status"]')?.textContent).toContain('code de vérification');
  });

  it('vérifie une adresse avec le code reçu', async () => {
    const { f, api, el } = setup();
    await flush(f);
    type(el, 'input[autocomplete="one-time-code"]', '123456');
    button(el, /Vérifier/).click();
    await flush(f);
    expect(api.verifyTestAddress).toHaveBeenCalledWith('a2', '123456');
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Adresse vérifiée');
  });

  it('supprime une adresse après confirmation', async () => {
    const { f, api, dialogs, el } = setup();
    await flush(f);
    (dialogs.confirm as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false);
    button(el, /Supprimer/).click();
    await flush(f);
    expect(api.removeTestAddress).not.toHaveBeenCalled();
    button(el, /Supprimer/).click();
    await flush(f);
    expect(api.removeTestAddress).toHaveBeenCalledWith('a1');
  });

  it('lance les tests et enregistre le constat manuel', async () => {
    const { f, api, el } = setup();
    await flush(f);
    button(el, /Envoyer les tests/).click();
    await flush(f);
    expect(api.runTests).toHaveBeenCalledWith('all');
    expect(el.querySelector('[role="status"]')?.textContent).toContain('2 message(s)');
    change(el.querySelector('select[aria-label^="Constat"]')!, 'spam');
    await flush(f);
    expect(api.recordResult).toHaveBeenCalledWith('d1', 'spam');
    change(el.querySelector('select[aria-label^="Constat"]')!, '');
    await flush(f);
    expect(api.recordResult).toHaveBeenCalledTimes(1);
  });

  it('envoi en échec : erreur visible et nouvelle tentative', async () => {
    const failed = { ...DELIVERY, status: 'DEAD', error: 'smtp_rejected', acceptedAt: null };
    const { f, api, el } = setup({ deliveries: vi.fn().mockResolvedValue([failed]) });
    await flush(f);
    expect(el.textContent).toContain('smtp_rejected');
    expect(el.querySelector('select[aria-label^="Constat"]')).toBeNull();
    button(el, /Réessayer/).click();
    await flush(f);
    expect(api.retryDelivery).toHaveBeenCalledWith('d1');
  });

  it('historique vide', async () => {
    const { f, el } = setup({ deliveries: vi.fn().mockResolvedValue([]) });
    await flush(f);
    expect(el.textContent).toContain('Aucun envoi de test');
  });

  it('édite un modèle : aperçu, enregistrement sensible, rétablissement', async () => {
    const { f, api, dialogs, el } = setup();
    await flush(f);
    expect(el.querySelector('form textarea')).toBeNull();
    change(el.querySelector('#tpl')!, 'reminder_1');
    await flush(f);
    expect(el.textContent).toContain('owner.firstName, confirmation.url');
    type(el, 'input[maxlength="200"]', 'Nouvel objet');
    button(el, /Aperçu/).click();
    await flush(f);
    expect(api.previewTemplate).toHaveBeenCalledWith(
      'reminder_1',
      expect.objectContaining({ subject: 'Nouvel objet' }),
    );
    expect(el.textContent).toContain('Objet rendu');
    el.querySelectorAll('form')[1]!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(dialogs.withReauth).toHaveBeenCalled();
    expect(api.saveTemplate).toHaveBeenCalledWith('reminder_1', expect.any(Object));
    button(el, /Rétablir/).click();
    await flush(f);
    expect(api.resetTemplate).toHaveBeenCalledWith('reminder_1');
    change(el.querySelector('#tpl')!, '');
    await flush(f);
    expect(el.querySelector('form textarea')).toBeNull();
  });

  it('modèle non personnalisé : pas de rétablissement ; réauthentification annulée : rien enregistré', async () => {
    const { f, api, el } = setup(
      {},
      dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) }),
    );
    await flush(f);
    change(el.querySelector('#tpl')!, 'delivery_test');
    await flush(f);
    expect(() => button(el, /Rétablir/)).toThrow();
    el.querySelectorAll('form')[1]!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.templates).toHaveBeenCalledTimes(1);
  });

  it('erreur de chargement affichée', async () => {
    const { f, el } = setup({
      testAddresses: vi.fn().mockRejectedValue(problem('x', 'Indisponible.')),
    });
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Indisponible.');
  });
});
