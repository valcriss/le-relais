import { Routes } from '@angular/router';
import { anonymousGuard, authGuard, homeGuard, logoutGuard, setupOpenGuard } from './core/guards';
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
  { label: 'Continuité', link: '/continuite', icon: 'clock' },
  { label: 'Notifications', link: '/notifications', icon: 'mail' },
  { label: 'Simulations', link: '/simulations', icon: 'refresh-cw' },
  { label: 'Sécurité', link: '/securite', icon: 'shield-check' },
  { label: 'Déconnexion', link: '/deconnexion', icon: 'log-out' },
];

const REFERENT_NAV: NavItem[] = [
  { label: 'Accueil', link: '/referent/accueil', icon: 'house' },
  { label: 'Dossiers', link: '/prototype/dossiers', icon: 'folder' },
  { label: 'Démarches', link: '/referent/accueil#demarches', icon: 'list-checks' },
  { label: 'Archives', link: '/referent/accueil#archives', icon: 'archive' },
  { label: 'Contacts', link: '/referent/accueil#contacts', icon: 'users' },
  { label: 'Aide', link: '/referent/accueil#aide', icon: 'help' },
  { label: 'Déconnexion', link: '/prototype/connexion', icon: 'log-out' },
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
    path: 'referent',
    component: AppShellComponent,
    data: { items: REFERENT_NAV, audience: 'Espace personne de confiance' },
    children: [
      {
        path: 'accueil',
        title: 'Accueil — Le Relais',
        loadComponent: () =>
          import('./features/prototype/referent.page').then((m) => m.ReferentPage),
      },
    ],
  },
];
