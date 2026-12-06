import { TestBed } from '@angular/core/testing';
import { AgentsApi } from '../../core/agents-api';
import { Dialogs } from '../../core/dialogs';
import { RecipesApi } from '../../core/recipes-api';
import { button, flush, type } from '../auth/dom.testing';
import { dialogsMock, problem } from '../folders/testing';
import { AGENT } from '../sources/testing';
import { AgentsPage } from './agents.page';

const CREATED = {
  agent: { ...AGENT, status: 'pending' as const },
  token: 'jeton-secret-0123456789abcdef',
  expiresAt: '2026-12-06T08:00:00.000Z',
  consoleUrl: 'https://console.exemple.test:8443',
  caSha256: 'ab12',
};

function setup(over: Record<string, unknown> = {}, dialogs = dialogsMock()) {
  const api = {
    agents: vi.fn().mockResolvedValue([AGENT]),
    createEnrollment: vi.fn().mockResolvedValue(CREATED),
    revoke: vi.fn().mockResolvedValue({ ...AGENT, status: 'revoked' }),
    deleteAgent: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: AgentsApi, useValue: api },
      { provide: RecipesApi, useValue: { destinations: vi.fn().mockResolvedValue([]) } },
      { provide: Dialogs, useValue: dialogs },
    ],
  });
  const f = TestBed.createComponent(AgentsPage);
  f.detectChanges();
  return { f, api, dialogs, el: f.nativeElement as HTMLElement };
}

const submit = async (f: ReturnType<typeof setup>['f'], el: HTMLElement) => {
  el.querySelector('form')!.dispatchEvent(new Event('submit'));
  await flush(f);
};

describe('AgentsPage', () => {
  it('liste les agents : état, version, ressources et espace libre', async () => {
    const { f, el } = setup();
    await flush(f);
    const row = el.querySelector('tbody tr')!;
    expect(row.textContent).toContain('Serveur A');
    expect(row.textContent).toContain('En ligne');
    expect(row.textContent).toContain('1.0.0');
    expect(row.textContent).toContain('Médias');
    expect(row.textContent).toContain('2,0 Ko libres');
  });

  it('agents jamais vus, sans ressource, incompatibles ou sans espace libre connu', async () => {
    const agents = [
      {
        ...AGENT,
        id: 'p',
        name: 'P',
        status: 'pending',
        version: null,
        lastSeenAt: null,
        resources: [],
      },
      {
        ...AGENT,
        id: 'i',
        name: 'I',
        compatible: false,
        resources: [
          {
            id: 'm',
            kind: 'files',
            label: 'M',
            available: false,
            freeBytes: null,
            disruptive: false,
          },
        ],
      },
    ];
    const { f, el } = setup({ agents: vi.fn().mockResolvedValue(agents) });
    await flush(f);
    const rows = el.querySelectorAll('tbody tr');
    expect(rows[0]!.textContent).toContain('jamais');
    expect(rows[0]!.textContent).toContain('En attente');
    expect(rows[1]!.textContent).toContain('incompatible');
    expect(rows[1]!.textContent).toContain('indisponible');
    expect(rows[1]!.textContent).not.toContain('libres');
  });

  it('aucun agent', async () => {
    const { f, el } = setup({ agents: vi.fn().mockResolvedValue([]) });
    await flush(f);
    expect(el.textContent).toContain('Aucun agent.');
  });

  it('crée un jeton (réauthentification), l’affiche avec l’URL et l’empreinte, puis le masque', async () => {
    const { f, api, dialogs, el } = setup();
    await flush(f);
    expect(button(el, /Créer un jeton/).disabled).toBe(true);
    type(el, 'input', ' Serveur B ');
    f.detectChanges();
    await submit(f, el);
    expect(dialogs.withReauth).toHaveBeenCalled();
    expect(api.createEnrollment).toHaveBeenCalledWith('Serveur B');
    expect(el.querySelector('#enroll-token')?.textContent).toBe(CREATED.token);
    expect(el.querySelector('#enroll-url')?.textContent).toBe(CREATED.consoleUrl);
    expect(el.querySelector('#enroll-ca')?.textContent).toBe(CREATED.caSha256);
    button(el, /J’ai noté/).click();
    await flush(f);
    expect(el.querySelector('#enroll-token')).toBeNull();
  });

  it('nom vide ou réauthentification annulée : aucun jeton', async () => {
    const dialogs = dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) });
    const { f, api, el } = setup({}, dialogs);
    await flush(f);
    await submit(f, el);
    expect(dialogs.withReauth).not.toHaveBeenCalled();
    type(el, 'input', 'B');
    f.detectChanges();
    await submit(f, el);
    expect(dialogs.withReauth).toHaveBeenCalled();
    expect(api.createEnrollment).not.toHaveBeenCalled();
    expect(el.querySelector('#enroll-token')).toBeNull();
  });

  it('erreurs de création et de chargement affichées', async () => {
    const { f, el } = setup({
      createEnrollment: vi.fn().mockRejectedValue(problem('x', 'Échec.')),
    });
    await flush(f);
    type(el, 'input', 'B');
    f.detectChanges();
    await submit(f, el);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Échec.');
    TestBed.resetTestingModule();
    const bad = setup({ agents: vi.fn().mockRejectedValue(problem('x', 'Illisible.')) });
    await flush(bad.f);
    expect(bad.el.querySelector('[role="alert"]')?.textContent).toContain('Illisible.');
  });

  it('révoque après confirmation et réauthentification ; pas de bouton pour un agent révoqué', async () => {
    const { f, api, dialogs, el } = setup();
    await flush(f);
    button(el, /Révoquer/).click();
    await flush(f);
    expect(dialogs.confirm).toHaveBeenCalled();
    expect(api.revoke).toHaveBeenCalledWith('a1');
    TestBed.resetTestingModule();
    const r = setup({ agents: vi.fn().mockResolvedValue([{ ...AGENT, status: 'revoked' }]) });
    await flush(r.f);
    expect(() => button(r.el, /Révoquer/)).toThrow();
  });

  it('supprime un agent ; refus, réauthentification annulée, erreur', async () => {
    const a = setup({}, dialogsMock({ confirm: vi.fn().mockResolvedValue(false) }));
    await flush(a.f);
    button(a.el, /Supprimer/).click();
    await flush(a.f);
    expect(a.api.deleteAgent).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const b = setup({}, dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) }));
    await flush(b.f);
    button(b.el, /Supprimer/).click();
    await flush(b.f);
    // Une fois pour la page, une fois pour les destinations : aucun rechargement après un refus.
    expect(b.api.agents).toHaveBeenCalledTimes(2);
    TestBed.resetTestingModule();
    const c = setup({ deleteAgent: vi.fn().mockRejectedValue(problem('x', 'Impossible.')) });
    await flush(c.f);
    button(c.el, /Supprimer/).click();
    await flush(c.f);
    expect(c.el.querySelector('[role="alert"]')?.textContent).toContain('Impossible.');
    TestBed.resetTestingModule();
    const d = setup();
    await flush(d.f);
    button(d.el, /Supprimer/).click();
    await flush(d.f);
    expect(d.api.deleteAgent).toHaveBeenCalledWith('a1');
  });
});
