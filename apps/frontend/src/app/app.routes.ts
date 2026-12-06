import { Routes } from '@angular/router';
import { anonymousGuard, authGuard, homeGuard, logoutGuard, setupOpenGuard } from './core/guards';
import { referentGuard, referentLogoutGuard } from './core/referent-guard';
import { AppShellComponent, type NavItem } from './layouts/app-shell';

const ADMIN_NAV: NavItem[] = [
  { label: 'Tableau de bord', link: '/prototype/tableau-de-bord', icon: 'activity' },
  { label: 'Dossiers', link: '/prototype/dossiers', icon: 'folder' },
  { label: 'Application', link: '/prototype/application', icon: 'server' },
  { label: 'Documents', link: '/prototype/documents', icon: 'files' },
  { label: 'Galerie', link: '/prototype/galerie', icon: 'images' },
  { label: 'Éditeur', link: '/prototype/editeur', icon: 'file-text' },
  { label: 'Recettes', link: '/prototype/recettes', icon: 'archive' },
  { label: 'Administration', link: '/prototype/administration', icon: 'settings' },
];

const ADMIN_REAL_NAV: NavItem[] = [
  { label: 'Dossiers', link: '/dossiers', icon: 'folder' },
  { label: 'Contacts', link: '/contacts', icon: 'users' },
  { label: 'Personnes de confiance', link: '/personnes', icon: 'users' },
  { label: 'Agents', link: '/agents', icon: 'server' },
  { label: 'Continuité', link: '/continuite', icon: 'clock' },
  { label: 'Notifications', link: '/notifications', icon: 'mail' },
  { label: 'Simulations', link: '/simulations', icon: 'refresh-cw' },
  { label: 'Système', link: '/systeme', icon: 'activity' },
  { label: 'Sécurité', link: '/securite', icon: 'shield-check' },
  { label: 'Déconnexion', link: '/deconnexion', icon: 'log-out' },
];

const REFERENT_NAV: NavItem[] = [
  { label: 'Accueil', link: '/referent/accueil', icon: 'house' },
  { label: 'Dossiers', link: '/referent/dossiers', icon: 'folder' },
  { label: 'Démarches', link: '/referent/demarches', icon: 'list-checks' },
  { label: 'Recherche', link: '/referent/recherche', icon: 'search' },
  { label: 'Annuaire', link: '/referent/annuaire', icon: 'users' },
  { label: 'Export', link: '/referent/export', icon: 'archive' },
  { label: 'Déconnexion', link: '/referent/deconnexion', icon: 'log-out' },
];

export const routes: Routes = [
  // Application réelle (lot 2) : le prototype fictif reste sous /prototype.
  { path: '', pathMatch: 'full', canActivate: [homeGuard], children: [] },
  {
    path: 'installation',
    title: 'Installation — Le Relais',
    canActivate: [setupOpenGuard],
    loadComponent: () => import('./features/auth/setup.page').then((m) => m.SetupPage),
  },
  {
    path: 'connexion',
    title: 'Connexion — Le Relais',
    canActivate: [anonymousGuard],
    loadComponent: () => import('./features/auth/login.page').then((m) => m.LoginPage),
  },
  { path: 'deconnexion', canActivate: [logoutGuard], children: [] },
  // Confirmations par lien personnel : publiques (le jeton, dans le fragment, fait foi côté serveur).
  {
    path: 'confirmation',
    title: 'Confirmation — Le Relais',
    loadComponent: () =>
      import('./features/continuity/confirmation.page').then((m) => m.ConfirmationPage),
  },
  {
    path: 'simulation/confirmation',
    title: 'Simulation — Le Relais',
    data: { simulation: true },
    loadComponent: () =>
      import('./features/continuity/confirmation.page').then((m) => m.ConfirmationPage),
  },
  {
    path: '',
    component: AppShellComponent,
    canActivate: [authGuard],
    data: { items: ADMIN_REAL_NAV },
    children: [
      {
        path: 'dossiers',
        title: 'Dossiers — Le Relais',
        loadComponent: () => import('./features/folders/folders.page').then((m) => m.FoldersPage),
      },
      {
        path: 'dossiers/:id',
        title: 'Dossier — Le Relais',
        loadComponent: () => import('./features/folders/folder.page').then((m) => m.FolderPage),
      },
      {
        path: 'contacts',
        title: 'Contacts — Le Relais',
        loadComponent: () => import('./features/folders/contacts.page').then((m) => m.ContactsPage),
      },
      {
        path: 'personnes',
        title: 'Personnes de confiance — Le Relais',
        loadComponent: () => import('./features/trusted/trusted.page').then((m) => m.TrustedPage),
      },
      {
        path: 'dossiers/:id/demarches',
        title: 'Démarches préparées — Le Relais',
        loadComponent: () =>
          import('./features/trusted/task-definitions.page').then((m) => m.TaskDefinitionsPage),
      },
      {
        path: 'agents',
        title: 'Agents — Le Relais',
        loadComponent: () => import('./features/agents/agents.page').then((m) => m.AgentsPage),
      },
      {
        path: 'continuite',
        title: 'Continuité — Le Relais',
        loadComponent: () =>
          import('./features/continuity/continuity.page').then((m) => m.ContinuityPage),
      },
      {
        path: 'notifications',
        title: 'Notifications — Le Relais',
        loadComponent: () =>
          import('./features/continuity/notifications.page').then((m) => m.NotificationsPage),
      },
      {
        path: 'simulations',
        title: 'Simulations — Le Relais',
        loadComponent: () =>
          import('./features/continuity/simulations.page').then((m) => m.SimulationsPage),
      },
      {
        path: 'systeme',
        title: 'Système — Le Relais',
        loadComponent: () => import('./features/system/system.page').then((m) => m.SystemPage),
      },
      {
        path: 'securite',
        title: 'Centre de sécurité — Le Relais',
        loadComponent: () => import('./features/auth/security.page').then((m) => m.SecurityPage),
      },
    ],
  },
  {
    path: 'prototype/connexion',
    title: 'Connexion — Le Relais',
    loadComponent: () => import('./features/prototype/login.page').then((m) => m.LoginPage),
  },
  {
    path: 'prototype',
    component: AppShellComponent,
    data: { items: ADMIN_NAV },
    children: [
      {
        path: 'tableau-de-bord',
        title: 'Tableau de bord — Le Relais',
        loadComponent: () =>
          import('./features/prototype/dashboard.page').then((m) => m.DashboardPage),
      },
      {
        path: 'dossiers',
        title: 'Dossiers — Le Relais',
        loadComponent: () => import('./features/prototype/tree.page').then((m) => m.TreePage),
      },
      {
        path: 'application',
        title: 'Application — Le Relais',
        loadComponent: () =>
          import('./features/prototype/application.page').then((m) => m.ApplicationPage),
      },
      {
        path: 'documents',
        title: 'Documents — Le Relais',
        loadComponent: () =>
          import('./features/prototype/documents.page').then((m) => m.DocumentsPage),
      },
      {
        path: 'galerie',
        title: 'Galerie — Le Relais',
        loadComponent: () => import('./features/prototype/gallery.page').then((m) => m.GalleryPage),
      },
      {
        path: 'editeur',
        title: 'Éditeur — Le Relais',
        loadComponent: () => import('./features/prototype/editor.page').then((m) => m.EditorPage),
      },
      {
        path: 'recettes',
        title: 'Recettes — Le Relais',
        loadComponent: () => import('./features/prototype/recipes.page').then((m) => m.RecipesPage),
      },
      {
        path: 'administration',
        title: 'Administration — Le Relais',
        loadComponent: () => import('./features/prototype/admin.page').then((m) => m.AdminPage),
      },
    ],
  },
  {
    path: 'acces',
    title: 'Accès — Le Relais',
    loadComponent: () => import('./features/referent/access.page').then((m) => m.AccessPage),
  },
  {
    path: 'acces/terminee',
    title: 'Accès terminé — Le Relais',
    loadComponent: () => import('./features/referent/ended.page').then((m) => m.AccessEndedPage),
  },
  { path: 'referent/deconnexion', canActivate: [referentLogoutGuard], children: [] },
  {
    path: 'referent',
    component: AppShellComponent,
    canActivate: [referentGuard],
    data: { items: REFERENT_NAV, audience: 'Espace personne de confiance' },
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'accueil' },
      {
        path: 'accueil',
        title: 'Accueil — Le Relais',
        loadComponent: () =>
          import('./features/referent/home.page').then((m) => m.ReferentHomePage),
      },
      {
        path: 'dossiers',
        title: 'Dossiers — Le Relais',
        loadComponent: () =>
          import('./features/referent/folders.page').then((m) => m.ReferentFoldersPage),
      },
      {
        path: 'dossiers/:id',
        title: 'Dossier — Le Relais',
        loadComponent: () =>
          import('./features/referent/folder.page').then((m) => m.ReferentFolderPage),
      },
      {
        path: 'demarches',
        title: 'Démarches — Le Relais',
        loadComponent: () =>
          import('./features/referent/tasks.page').then((m) => m.ReferentTasksPage),
      },
      {
        path: 'recherche',
        title: 'Recherche — Le Relais',
        loadComponent: () =>
          import('./features/referent/search.page').then((m) => m.ReferentSearchPage),
      },
      {
        path: 'annuaire',
        title: 'Annuaire — Le Relais',
        loadComponent: () =>
          import('./features/referent/directory.page').then((m) => m.ReferentDirectoryPage),
      },
      {
        path: 'export',
        title: 'Export — Le Relais',
        loadComponent: () =>
          import('./features/referent/export.page').then((m) => m.ReferentExportPage),
      },
    ],
  },
];
