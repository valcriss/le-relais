import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { ReferentApi, ReferentStore } from '../../core/referent-api';
import { button, flush, type } from '../auth/dom.testing';
import { AccessPage } from './access.page';
import { AccessEndedPage } from './ended.page';
import { ReferentDirectoryPage } from './directory.page';
import { ReferentExportPage } from './export.page';
import { ReferentFolderPage } from './folder.page';
import { ReferentFoldersPage } from './folders.page';
import { ReferentHomePage } from './home.page';
import { ReferentSearchPage } from './search.page';
import { ReferentTasksPage } from './tasks.page';
import { DASHBOARD, FOLDER, SESSION, TASK, TASK_DETAIL, problem, referentApi } from './testing';

type Over = Parameters<typeof referentApi>[0];
function setup<T>(cmp: new () => T, over: Over = {}, route: { id?: string; t?: string } = {}) {
  const api = referentApi(over);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: ReferentApi, useValue: api },
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: {
            paramMap: { get: (k: string) => (k === 'id' ? (route.id ?? 'f1') : null) },
            queryParamMap: { get: (k: string) => (k === 't' ? (route.t ?? null) : null) },
          },
        },
      },
    ],
  });
  TestBed.inject(ReferentStore).session.set(SESSION);
  const f = TestBed.createComponent(cmp);
  f.detectChanges();
  return { f, api, el: f.nativeElement as HTMLElement };
}
const text = (el: HTMLElement) => el.textContent ?? '';
const select = (el: HTMLElement, sel: string, value: string) => {
  const s = el.querySelector<HTMLSelectElement>(sel)!;
  s.value = value;
  s.dispatchEvent(new Event('change'));
};

describe('AccessPage', () => {
  const TOKEN = 'a'.repeat(43);
  function enter(hash: string, over: Over = {}) {
    history.replaceState(null, '', `/acces${hash}`);
    const r = setup(AccessPage, over);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    return { ...r, navigate };
  }
  it('l’ouverture ne crée aucune session et retire le jeton de la barre d’adresse', async () => {
    const { f, api, el } = enter(`#t=${TOKEN}`);
    await flush(f);
    expect(api.exchange).not.toHaveBeenCalled();
    expect(location.hash).toBe('');
    expect(text(el)).toContain('Ouvrir mon espace');
  });
  it('le bouton échange le jeton puis ouvre l’accueil', async () => {
    const { f, api, el, navigate } = enter(`#t=${TOKEN}`);
    button(el, /Ouvrir/).click();
    await flush(f);
    expect(api.exchange).toHaveBeenCalledWith(TOKEN);
    expect(navigate).toHaveBeenCalledWith('/referent/accueil');
  });
  it.each(['', '#t=', '#x=abc', '#t=a b', '#t=<x>'])('lien incomplet %j', async (hash) => {
    const { f, api, el } = enter(hash);
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('incomplet');
    expect(el.querySelector('button')).toBeNull();
    expect(api.exchange).not.toHaveBeenCalled();
  });
  it('lien refusé : message du serveur, nouvelle tentative possible', async () => {
    const { f, el, navigate } = enter(`#t=${TOKEN}`, {
      exchange: vi.fn().mockRejectedValue(problem('invalid_link', 'Ce lien n’est pas valable.')),
    });
    button(el, /Ouvrir/).click();
    await flush(f);
    expect(text(el)).toContain('pas valable');
    expect(navigate).not.toHaveBeenCalled();
    expect(button(el, /Ouvrir/).disabled).toBe(false);
  });
  it('page neutre de fin d’accès', () => {
    TestBed.configureTestingModule({});
    const f = TestBed.createComponent(AccessEndedPage);
    f.detectChanges();
    expect(text(f.nativeElement)).toContain('Accès terminé');
    expect(TestBed.inject(DOCUMENT)).toBeTruthy();
  });
});

describe('ReferentHomePage', () => {
  it('accueil, avancement et priorités', async () => {
    const { f, el } = setup(ReferentHomePage);
    await flush(f);
    const t = text(el);
    expect(t).toContain('Bonjour Alice');
    expect(t).toContain('Camille');
    expect(t).toContain('Merci de votre aide.');
    expect(t).toContain('20 %');
    expect(t).toContain('Prévenir la banque');
    expect(t).toContain('Élevée');
  });
  it('sans priorité : état vide ; erreur affichée', async () => {
    const a = setup(ReferentHomePage, {
      dashboard: vi.fn().mockResolvedValue({ ...DASHBOARD, priority: [] }),
    });
    await flush(a.f);
    expect(text(a.el)).toContain('Aucune démarche prioritaire');
    TestBed.resetTestingModule();
    const b = setup(ReferentHomePage, {
      dashboard: vi.fn().mockRejectedValue(problem('x', 'Indisponible.')),
    });
    await flush(b.f);
    expect(b.el.querySelector('[role="alert"]')?.textContent).toContain('Indisponible');
  });
  it('sans message d’accueil', async () => {
    TestBed.configureTestingModule({});
    const { f, el } = setup(ReferentHomePage);
    TestBed.inject(ReferentStore).session.set({ ...SESSION, welcomeMessage: null });
    await flush(f);
    expect(el.querySelector('.welcome')).toBeNull();
  });
});

describe('ReferentFoldersPage', () => {
  it('liste et filtre', async () => {
    const { f, api, el } = setup(ReferentFoldersPage);
    await flush(f);
    expect(text(el)).toContain('Dossier A');
    type(el, 'input[type="search"]', ' vac ');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.folders).toHaveBeenLastCalledWith('vac');
  });
  it('vide ou en erreur', async () => {
    const a = setup(ReferentFoldersPage, { folders: vi.fn().mockResolvedValue([]) });
    await flush(a.f);
    expect(text(a.el)).toContain('Aucun dossier');
    TestBed.resetTestingModule();
    const b = setup(ReferentFoldersPage, {
      folders: vi.fn().mockRejectedValue(problem('x', 'Panne.')),
    });
    await flush(b.f);
    expect(text(b.el)).toContain('Panne.');
  });
});

describe('ReferentFolderPage', () => {
  it('affiche instructions, procédures, contacts, documents et démarches', async () => {
    const { f, el } = setup(ReferentFolderPage);
    await flush(f);
    const t = text(el);
    expect(el.querySelector('h1')?.textContent).toContain('Dossier A');
    expect(t).toContain('Instructions');
    expect(t).toContain('coffre-a');
    expect(t).toContain('Procédure A');
    expect(t).toContain('Hébergeur (Société)');
    expect(t).toContain('En cas de panne');
    expect(t).toContain('Seul');
    expect(t).toContain('10 o');
    expect(t).toContain('5 Ko');
    expect(t).toContain('2.9 Mo');
    expect(t).toContain('Prévenir la banque');
    expect(el.querySelector('a[download]')?.getAttribute('href')).toContain(
      '/documents/d1/content',
    );
  });
  it('fichiers des serveurs : liste des sources, navigateur ouvert puis refermé', async () => {
    const source = {
      id: 's1',
      folderId: 'f1',
      name: 'Photos',
      agentId: 'a1',
      agentName: 'Serveur A',
      resourceId: 'm',
      resourceLabel: 'Médias',
      subPath: '',
      agentStatus: 'online',
      lastSeenAt: null,
    };
    const { f, api, el } = setup(ReferentFolderPage, {
      sources: vi.fn().mockResolvedValue([source]),
    });
    await flush(f);
    expect(text(el)).toContain('Fichiers des serveurs');
    expect(text(el)).toContain('Serveur A · Médias');
    expect(el.querySelector('rl-source-browser')).toBeNull();
    button(el, /Photos/).click();
    await flush(f);
    expect(api.listing).toHaveBeenCalledWith('s1', '');
    expect(el.querySelector('rl-source-browser')).not.toBeNull();
    button(el, /Photos/).click();
    await flush(f);
    expect(el.querySelector('rl-source-browser')).toBeNull();
  });
  it('sans source, aucune section de fichiers', async () => {
    const { f, el } = setup(ReferentFolderPage);
    await flush(f);
    expect(text(el)).not.toContain('Fichiers des serveurs');
  });
  it('sections vides', async () => {
    const { f, el } = setup(ReferentFolderPage, {
      folder: vi.fn().mockResolvedValue({
        ...FOLDER,
        instructions: '',
        bitwardenRefs: [],
      }),
      procedures: vi.fn().mockResolvedValue([]),
      contacts: vi.fn().mockResolvedValue([]),
      documents: vi.fn().mockResolvedValue([]),
      tasks: vi.fn().mockResolvedValue([]),
    });
    await flush(f);
    const t = text(el);
    for (const s of [
      'Aucune instruction',
      'Aucune procédure',
      'Aucun contact',
      'Aucun document',
      'Aucune démarche',
    ])
      expect(t).toContain(s);
  });
  it('ajoute une démarche complémentaire', async () => {
    const { f, api, el } = setup(ReferentFolderPage);
    await flush(f);
    expect(button(el, /Ajouter/).disabled).toBe(true);
    type(el, 'input[maxlength="200"]', ' Appeler le notaire ');
    select(el, 'select', 'high');
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.addTask).toHaveBeenCalledWith('f1', {
      title: 'Appeler le notaire',
      description: '',
      priority: 'high',
    });
    expect(text(el)).toContain('Appeler le notaire');
  });
  it('dossier refusé ou ajout refusé : message du serveur', async () => {
    const a = setup(ReferentFolderPage, {
      folder: vi.fn().mockRejectedValue(problem('not_found', 'Introuvable.', 404)),
    });
    await flush(a.f);
    expect(text(a.el)).toContain('Introuvable.');
    TestBed.resetTestingModule();
    const b = setup(ReferentFolderPage, {
      addTask: vi.fn().mockRejectedValue(problem('too_many_tasks', 'Trop de démarches.')),
    });
    await flush(b.f);
    type(b.el, 'input[maxlength="200"]', 'x');
    b.el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(b.f);
    expect(text(b.el)).toContain('Trop de démarches.');
  });
});

describe('ReferentTasksPage', () => {
  it('liste, filtre et ouvre le détail demandé par l’URL', async () => {
    const { f, api, el } = setup(ReferentTasksPage, {}, { t: 'i1' });
    await flush(f);
    await flush(f);
    expect(api.task).toHaveBeenCalledWith('i1');
    const t = text(el);
    expect(t).toContain('à faire avant le');
    expect(t).toContain('Confiée à Alice Exemple');
    expect(t).toContain('Étape préalable');
    expect(t).toContain('2 autre(s) démarche(s) hors de votre périmètre');
    expect(t).toContain('À faire → En cours');
    expect(t).toContain('Fait.');
    select(el, 'select', 'DONE');
    await flush(f);
    expect(api.tasks).toHaveBeenLastCalledWith({ status: 'DONE', mine: false });
  });
  it('change l’état, commente, gère les refus', async () => {
    const { f, api, el } = setup(ReferentTasksPage);
    await flush(f);
    button(el, /Prévenir la banque/).click();
    await flush(f);
    select(el, '#detail ~ label select, section select', 'IN_PROGRESS');
    button(el, /Mettre à jour/).click();
    await flush(f);
    expect(api.setStatus).toHaveBeenCalledWith('i1', 'IN_PROGRESS');
    expect(text(el)).toContain('État mis à jour.');
    type(el, 'textarea', ' Banque prévenue ');
    el.querySelector('section form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.comment).toHaveBeenCalledWith('i1', 'Banque prévenue');
    expect(text(el)).toContain('Commentaire ajouté.');
    api.setStatus.mockRejectedValueOnce(problem('blocked_by_dependency', 'Prérequis à terminer.'));
    button(el, /Mettre à jour/).click();
    await flush(f);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Prérequis à terminer.');
  });
  it('vide, sans suite, erreurs de chargement et d’ouverture', async () => {
    const a = setup(ReferentTasksPage, { tasks: vi.fn().mockResolvedValue([]) });
    await flush(a.f);
    expect(text(a.el)).toContain('Aucune démarche');
    TestBed.resetTestingModule();
    const b = setup(ReferentTasksPage, {
      tasks: vi.fn().mockResolvedValue([{ ...TASK, dueAt: null }]),
      task: vi.fn().mockRejectedValue(problem('not_found', 'Introuvable.', 404)),
    });
    await flush(b.f);
    button(b.el, /Prévenir/).click();
    await flush(b.f);
    expect(text(b.el)).toContain('Introuvable.');
    TestBed.resetTestingModule();
    const c = setup(ReferentTasksPage, {
      tasks: vi.fn().mockRejectedValue(problem('x', 'Panne.')),
    });
    await flush(c.f);
    expect(text(c.el)).toContain('Panne.');
  });
  it('détail sans responsable ni bloqueur ; historique vide ; actions sans détail ouvert ignorées', async () => {
    const { f, api, el } = setup(ReferentTasksPage, {
      task: vi.fn().mockResolvedValue({
        ...TASK_DETAIL,
        assigneeName: null,
        blockedBy: [],
        hiddenBlockers: 0,
        events: [],
      }),
    });
    await flush(f);
    button(el, /Prévenir/).click();
    await flush(f);
    expect(text(el)).toContain('Aucun événement.');
    expect(text(el)).not.toContain('Confiée à');
    expect(api.task).toHaveBeenCalled();
  });
});

describe('ReferentDirectoryPage', () => {
  it('affiche les coordonnées partagées', async () => {
    const { f, el } = setup(ReferentDirectoryPage);
    await flush(f);
    const t = text(el);
    expect(t).toContain('Alice Exemple');
    expect(t).toContain('(vous)');
    expect(t).toContain('Famille');
    expect(t).toContain('0102030405');
    expect(t).toContain('a@exemple.test');
    expect(t).toContain('Bob Exemple');
  });
  it('vide ou en erreur', async () => {
    const a = setup(ReferentDirectoryPage, { directory: vi.fn().mockResolvedValue([]) });
    await flush(a.f);
    expect(text(a.el)).toContain('Aucune coordonnée partagée');
    TestBed.resetTestingModule();
    const b = setup(ReferentDirectoryPage, {
      directory: vi.fn().mockRejectedValue(problem('x', 'Panne.')),
    });
    await flush(b.f);
    expect(text(b.el)).toContain('Panne.');
  });
});

describe('ReferentSearchPage', () => {
  it('exige deux caractères, regroupe les résultats et renvoie vers le dossier', async () => {
    const { f, api, el } = setup(ReferentSearchPage, {
      search: vi.fn().mockResolvedValue({
        folders: [{ id: 'f1', name: 'Dossier A' }],
        procedures: [{ id: 'p1', folderId: 'f1', title: 'Procédure A' }],
        documents: [{ id: 'd1', folderId: 'f1', name: 'a.txt' }],
        contacts: [{ id: 'c1', folderId: 'f1', name: 'Hébergeur' }],
        tasks: [{ id: 'i1', folderId: 'f1', title: 'Prévenir' }],
      }),
    });
    expect(button(el, /Rechercher/).disabled).toBe(true);
    type(el, 'input[type="search"]', ' ba ');
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.search).toHaveBeenCalledWith('ba');
    const links = Array.from(el.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(links).toEqual(Array(5).fill('/referent/dossiers/f1'));
    for (const g of ['Dossiers', 'Procédures', 'Documents', 'Contacts', 'Démarches'])
      expect(text(el)).toContain(g);
  });
  it('aucun résultat ou erreur', async () => {
    const { f, el } = setup(ReferentSearchPage);
    type(el, 'input[type="search"]', 'zz');
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(text(el)).toContain('Aucun résultat.');
    TestBed.resetTestingModule();
    const b = setup(ReferentSearchPage, {
      search: vi.fn().mockRejectedValue(problem('x', 'Panne.')),
    });
    type(b.el, 'input[type="search"]', 'zz');
    b.el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(b.f);
    expect(text(b.el)).toContain('Panne.');
  });
});

describe('ReferentExportPage', () => {
  function withUrl() {
    const create = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    return { create, revoke };
  }
  it('code reçu par e-mail, validé, puis archive téléchargée ; le code ne sert qu’une fois', async () => {
    const urls = withUrl();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const { f, api, el } = setup(ReferentExportPage);
    expect(text(el)).toContain('a***@exemple.test');
    button(el, /Recevoir un code/).click();
    await flush(f);
    expect(api.requestCode).toHaveBeenCalled();
    expect(button(el, /Valider/).disabled).toBe(true);
    type(el, 'input[inputmode="numeric"]', '123456');
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(api.verifyCode).toHaveBeenCalledWith('123456');
    button(el, /Télécharger/).click();
    await flush(f);
    expect(api.exportArchive).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    expect(urls.revoke).toHaveBeenCalledWith('blob:x');
    expect(text(el)).toContain('nouvel export');
    expect(button(el, /Recevoir un code/)).toBeTruthy();
    click.mockRestore();
  });
  it('refus à chaque étape : message du serveur', async () => {
    withUrl();
    const { f, el } = setup(ReferentExportPage, {
      requestCode: vi
        .fn()
        .mockRejectedValueOnce(problem('rate_limited', 'Patientez.', 429))
        .mockResolvedValue(undefined),
      verifyCode: vi.fn().mockRejectedValue(problem('invalid_code', 'Code incorrect.', 422)),
      exportArchive: vi.fn().mockRejectedValue(problem('otp_required', 'Code requis.')),
    });
    button(el, /Recevoir/).click();
    await flush(f);
    expect(text(el)).toContain('Patientez.');
    button(el, /Recevoir/).click();
    await flush(f);
    type(el, 'input[inputmode="numeric"]', '000000');
    await flush(f);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush(f);
    expect(text(el)).toContain('Code incorrect.');
    expect(el.querySelector('input[inputmode="numeric"]')).not.toBeNull();
  });
  it('téléchargement refusé', async () => {
    withUrl();
    const { f, el } = setup(ReferentExportPage, {
      exportArchive: vi.fn().mockRejectedValue(problem('otp_required', 'Code requis.')),
    });
    (f.componentInstance as unknown as { step: { set(v: string): void } }).step.set('ready');
    await flush(f);
    button(el, /Télécharger/).click();
    await flush(f);
    expect(text(el)).toContain('Code requis.');
  });
});
