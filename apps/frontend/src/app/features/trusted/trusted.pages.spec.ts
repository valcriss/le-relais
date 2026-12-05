import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import type { TaskDefinitionView, TrustedUserDetail } from '@relais/contracts';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { TrustedApi } from '../../core/trusted-api';
import { button, flush, type } from '../auth/dom.testing';
import { dialogsMock, foldersApi, problem } from '../folders/testing';
import { TaskDefinitionsPage } from './task-definitions.page';
import { TrustedPage } from './trusted.page';

const DETAIL: TrustedUserDetail = {
  id: 't1',
  displayName: 'Alice Exemple',
  firstName: 'Alice',
  label: 'Famille',
  phone: '0102030405',
  welcomeMessage: 'Bonjour',
  shareContact: true,
  activeSessions: 2,
  emails: [
    { id: 'e1', email: 'alice@exemple.test', verified: true, link: 'active', lastUsedAt: null },
    { id: 'e2', email: 'ancien@exemple.test', verified: true, link: 'revoked', lastUsedAt: null },
    { id: 'e3', email: 'nouveau@exemple.test', verified: false, link: 'none', lastUsedAt: null },
  ],
};
const DEF: TaskDefinitionView = {
  id: 'k1',
  folderId: 'f1',
  title: 'Prévenir la banque',
  description: '',
  position: 0,
  priority: 'high',
  dueAfterDays: 2,
  assigneeId: null,
  prerequisiteIds: ['k0'],
  version: 1,
};

type Mock = Record<string, ReturnType<typeof vi.fn>>;
function trustedApi(over: Mock = {}): Mock {
  return {
    detail: vi.fn().mockResolvedValue(DETAIL),
    updateProfile: vi.fn().mockResolvedValue({ ...DETAIL, displayName: 'Alice B.' }),
    addEmail: vi.fn().mockResolvedValue(DETAIL.emails[2]),
    resendCode: vi.fn().mockResolvedValue(undefined),
    verifyEmail: vi.fn().mockResolvedValue(DETAIL.emails[0]),
    removeEmail: vi.fn().mockResolvedValue(undefined),
    regenerateLink: vi.fn().mockResolvedValue(DETAIL.emails[0]),
    revokeLink: vi.fn().mockResolvedValue(DETAIL.emails[0]),
    revokeSessions: vi.fn().mockResolvedValue({ revoked: 2 }),
    taskDefinitions: vi
      .fn()
      .mockResolvedValue([DEF, { ...DEF, id: 'k2', dueAfterDays: null, prerequisiteIds: [] }]),
    createTask: vi.fn().mockResolvedValue(DEF),
    updateTask: vi.fn().mockResolvedValue(DEF),
    deleteTask: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
}
function setup<T>(cmp: new () => T, over: Mock = {}, dialogs = dialogsMock()) {
  const api = trustedApi(over);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: TrustedApi, useValue: api },
      { provide: FoldersApi, useValue: foldersApi() },
      { provide: Dialogs, useValue: dialogs },
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => 'f1' } } } },
    ],
  });
  const f = TestBed.createComponent(cmp);
  f.detectChanges();
  return { f, api, dialogs, el: f.nativeElement as HTMLElement };
}
const text = (el: HTMLElement) => el.textContent ?? '';

describe('TrustedPage', () => {
  async function opened(over: Mock = {}, dialogs = dialogsMock()) {
    const r = setup(TrustedPage, over, dialogs);
    await flush(r.f);
    button(r.el, /Exemple|Alice|Bob/).click();
    await flush(r.f);
    return r;
  }

  it('affiche profil, états des liens et sessions ; aucun lien n’est montré', async () => {
    const { el } = await opened();
    const t = text(el);
    expect(t).toContain('Lien actif');
    expect(t).toContain('Lien révoqué');
    expect(t).toContain('à vérifier');
    expect(t).toContain('2 session(s) ouverte(s)');
    expect(t).not.toContain('/acces#t=');
    expect((el.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Bonjour');
  });

  it('enregistre le profil (champs vides ramenés à aucun)', async () => {
    const { f, api, el } = await opened();
    type(el, 'input[type="text"], input:not([type])', ' Alice B. ');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api['updateProfile']).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ shareContact: true, label: 'Famille' }),
    );
    expect(text(el)).toContain('Profil enregistré.');
  });

  it('ajoute une adresse, vérifie le code, renvoie le code', async () => {
    const { f, api, el } = await opened();
    type(el, 'input[type="email"]', 'nouvelle@exemple.test');
    await flush(f);
    el.querySelectorAll('form')[1]!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api['addEmail']).toHaveBeenCalledWith('t1', 'nouvelle@exemple.test');
    type(el, 'input[inputmode="numeric"]', '123456');
    button(el, /Vérifier/).click();
    await flush(f);
    expect(api['verifyEmail']).toHaveBeenCalledWith('t1', 'e3', '123456');
    button(el, /Renvoyer/).click();
    await flush(f);
    expect(api['resendCode']).toHaveBeenCalledWith('t1', 'e3');
  });

  it('actions sensibles : régénérer, révoquer, retirer, sessions — avec réauthentification', async () => {
    const { f, api, dialogs, el } = await opened();
    button(el, /Régénérer le lien alice/).click();
    await flush(f);
    expect(api['regenerateLink']).toHaveBeenCalledWith('t1', 'e1');
    button(el, /Révoquer le lien alice/).click();
    await flush(f);
    expect(api['revokeLink']).toHaveBeenCalledWith('t1', 'e1');
    button(el, /Retirer ancien/).click();
    await flush(f);
    expect(api['removeEmail']).toHaveBeenCalledWith('t1', 'e2');
    expect(text(el)).toContain('Adresse retirée.');
    button(el, /Révoquer les sessions/).click();
    await flush(f);
    expect(api['revokeSessions']).toHaveBeenCalledWith('t1');
    expect(text(el)).toContain('2 session(s) révoquée(s).');
    expect(dialogs.withReauth).toHaveBeenCalledTimes(4);
  });

  it('réauthentification annulée : rien n’est fait', async () => {
    const dialogs = dialogsMock({ withReauth: vi.fn().mockResolvedValue(undefined) });
    const { f, el } = await opened({}, dialogs);
    button(el, /Régénérer le lien alice/).click();
    await flush(f);
    expect(text(el)).not.toContain('Lien régénéré');
    button(el, /Révoquer les sessions/).click();
    await flush(f);
    expect(text(el)).not.toContain('révoquée(s)');
  });

  it('erreurs du serveur affichées ; personne sans adresse', async () => {
    const { f, el } = await opened({
      verifyEmail: vi.fn().mockRejectedValue(problem('code_invalid', 'Code incorrect.')),
      detail: vi.fn().mockResolvedValue({ ...DETAIL, emails: [DETAIL.emails[2]] }),
    });
    type(el, 'input[inputmode="numeric"]', '000000');
    button(el, /Vérifier/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Code incorrect.');
    TestBed.resetTestingModule();
    const b = await opened({
      detail: vi.fn().mockResolvedValue({
        ...DETAIL,
        emails: [],
        activeSessions: 0,
        label: null,
        phone: null,
        welcomeMessage: null,
      }),
    });
    expect(text(b.el)).toContain('Aucune adresse.');
    expect(button(b.el, /Révoquer les sessions/).disabled).toBe(true);
  });

  it('liste en erreur', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TrustedApi, useValue: trustedApi() },
        {
          provide: FoldersApi,
          useValue: foldersApi({ trustedUsers: vi.fn().mockRejectedValue(problem('x', 'Panne.')) }),
        },
        { provide: Dialogs, useValue: dialogsMock() },
      ],
    });
    const f = TestBed.createComponent(TrustedPage);
    f.detectChanges();
    await flush(f);
    expect(text(f.nativeElement)).toContain('Panne.');
  });
});

describe('TaskDefinitionsPage', () => {
  it('liste les démarches préparées', async () => {
    const { f, el } = setup(TaskDefinitionsPage);
    await flush(f);
    const t = text(el);
    expect(t).toContain('Prévenir la banque');
    expect(t).toContain('échéance J+2');
    expect(t).toContain('1 prérequis');
  });

  it('ajoute une démarche avec échéance, responsable et prérequis', async () => {
    const { f, api, el } = setup(TaskDefinitionsPage);
    await flush(f);
    expect(button(el, /^\s*Ajouter\s*$/).disabled).toBe(true);
    type(el, 'input[maxlength="200"]', ' Clôturer ');
    type(el, 'input[type="number"]', '5');
    const sel = el.querySelectorAll('select');
    sel[1]!.value = 't1';
    sel[1]!.dispatchEvent(new Event('change'));
    const boxes = el.querySelectorAll<HTMLInputElement>('fieldset input[type="checkbox"]');
    boxes[0]!.dispatchEvent(new Event('change'));
    boxes[0]!.dispatchEvent(new Event('change'));
    boxes[1]!.dispatchEvent(new Event('change'));
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api['createTask']).toHaveBeenCalledWith(
      'f1',
      expect.objectContaining({
        title: 'Clôturer',
        priority: 'normal',
        dueAfterDays: 5,
        assigneeId: 't1',
        prerequisiteIds: ['k2'],
      }),
    );
    expect(text(el)).toContain('Démarche ajoutée.');
  });

  it('ajout minimal sans échéance ni responsable', async () => {
    const { f, api, el } = setup(TaskDefinitionsPage);
    await flush(f);
    type(el, 'input[maxlength="200"]', 'Simple');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api['createTask']).toHaveBeenCalledWith('f1', {
      title: 'Simple',
      description: '',
      priority: 'normal',
      prerequisiteIds: [],
    });
  });

  it('supprime une démarche ; refus du serveur (cycle) affiché', async () => {
    const { f, api, el } = setup(TaskDefinitionsPage);
    await flush(f);
    button(el, /Supprimer Prévenir/).click();
    await flush(f);
    expect(api['deleteTask']).toHaveBeenCalledWith('k1');
    expect(text(el)).toContain('Démarche supprimée.');
    TestBed.resetTestingModule();
    const b = setup(TaskDefinitionsPage, {
      createTask: vi.fn().mockRejectedValue(problem('task_cycle', 'Dépendance circulaire.')),
    });
    await flush(b.f);
    type(b.el, 'input[maxlength="200"]', 'x');
    b.el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(b.f);
    expect(text(b.el)).toContain('Dépendance circulaire.');
  });

  it('aucune démarche préparée', async () => {
    const { f, el } = setup(TaskDefinitionsPage, {
      taskDefinitions: vi.fn().mockResolvedValue([]),
    });
    await flush(f);
    expect(text(el)).toContain('Aucune démarche préparée.');
  });
});

describe('TrustedApi', () => {
  it('construit les routes d’administration', async () => {
    const { provideHttpClient } = await import('@angular/common/http');
    const { HttpTestingController, provideHttpClientTesting } =
      await import('@angular/common/http/testing');
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const api = TestBed.inject(TrustedApi);
    const http = TestBed.inject(HttpTestingController);
    const cases: [() => Promise<unknown>, string, string, unknown?][] = [
      [() => api.detail('a/b'), 'GET', '/api/v1/trusted-users/a%2Fb'],
      [() => api.updateProfile('t', { firstName: 'A' }), 'PATCH', '/api/v1/trusted-users/t'],
      [() => api.addEmail('t', 'a@exemple.test'), 'POST', '/api/v1/trusted-users/t/emails'],
      [() => api.resendCode('t', 'e'), 'POST', '/api/v1/trusted-users/t/emails/e/resend'],
      [
        () => api.verifyEmail('t', 'e', '123456'),
        'POST',
        '/api/v1/trusted-users/t/emails/e/verify',
      ],
      [() => api.removeEmail('t', 'e'), 'DELETE', '/api/v1/trusted-users/t/emails/e'],
      [
        () => api.regenerateLink('t', 'e'),
        'POST',
        '/api/v1/trusted-users/t/emails/e/link/regenerate',
      ],
      [() => api.revokeLink('t', 'e'), 'POST', '/api/v1/trusted-users/t/emails/e/link/revoke'],
      [() => api.revokeSessions('t'), 'POST', '/api/v1/trusted-users/t/revoke-sessions'],
      [() => api.taskDefinitions('f'), 'GET', '/api/v1/folders/f/tasks', { tasks: [] }],
      [() => api.createTask('f', { title: 't' }), 'POST', '/api/v1/folders/f/tasks'],
      [() => api.updateTask('k', { title: 't' }), 'PATCH', '/api/v1/task-definitions/k'],
      [() => api.deleteTask('k'), 'DELETE', '/api/v1/task-definitions/k'],
    ];
    for (const [call, method, url, body] of cases) {
      const p = call();
      const r = http.expectOne(url);
      expect(r.request.method).toBe(method);
      r.flush((body ?? {}) as object);
      await p;
    }
    const p = api.detail('x');
    http
      .expectOne('/api/v1/trusted-users/x')
      .flush({ code: 'not_found', message: 'Non' }, { status: 404, statusText: 'x' });
    await expect(p).rejects.toMatchObject({ code: 'not_found' });
    http.verify();
  });
});
