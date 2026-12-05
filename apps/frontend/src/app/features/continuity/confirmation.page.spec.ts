import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { ContinuityApi } from '../../core/continuity-api';
import { button, flush } from '../auth/dom.testing';
import { ConfirmationPage } from './confirmation.page';
import { continuityApi, problem } from './testing';

const TOKEN = 'a'.repeat(43);

function setup(hash: string, simulation = false, over: Parameters<typeof continuityApi>[0] = {}) {
  const api = continuityApi(over);
  history.replaceState(null, '', `/confirmation${hash}`);
  TestBed.configureTestingModule({
    providers: [
      { provide: ContinuityApi, useValue: api },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { data: simulation ? { simulation: true } : {} } },
      },
    ],
  });
  const f = TestBed.createComponent(ConfirmationPage);
  f.detectChanges();
  return { f, api, el: f.nativeElement as HTMLElement };
}

describe('ConfirmationPage', () => {
  it('l’ouverture ne confirme rien et retire le jeton de la barre d’adresse', async () => {
    const { f, api, el } = setup(`#t=${TOKEN}`);
    await flush(f);
    expect(api.confirmWithToken).not.toHaveBeenCalled();
    expect(location.hash).toBe('');
    expect(el.textContent).toContain('Confirmer ma présence');
  });

  it('le bouton confirme avec le jeton du fragment', async () => {
    const { f, api, el } = setup(`#t=${TOKEN}`);
    button(el, /Je confirme/).click();
    await flush(f);
    expect(api.confirmWithToken).toHaveBeenCalledWith(TOKEN, false);
    expect(el.querySelector('[role="status"]')?.textContent).toContain('confirmée');
    expect(el.querySelector('button')).toBeNull();
  });

  it('page de simulation : route dédiée, avertissement fictif', async () => {
    const { f, api, el } = setup(`#t=${TOKEN}`, true);
    expect(el.textContent).toContain('aucun effet sur le plan réel');
    button(el, /Je confirme/).click();
    await flush(f);
    expect(api.confirmWithToken).toHaveBeenCalledWith(TOKEN, true);
  });

  it.each(['', '#t=', '#x=abc', '#t=abc def', '#t=<script>'])(
    'lien incomplet ou altéré %j',
    async (hash) => {
      const { f, api, el } = setup(hash);
      await flush(f);
      expect(el.querySelector('[role="alert"]')?.textContent).toContain('incomplet');
      expect(el.querySelector('button')).toBeNull();
      expect(api.confirmWithToken).not.toHaveBeenCalled();
    },
  );

  it('jeton refusé : message du serveur, nouvelle tentative possible', async () => {
    const { f, el } = setup(`#t=${TOKEN}`, false, {
      confirmWithToken: vi
        .fn()
        .mockRejectedValue(problem('invalid_token', 'Ce lien n’est plus valable.')),
    });
    button(el, /Je confirme/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('plus valable');
    expect(button(el, /Je confirme/).disabled).toBe(false);
  });
});
