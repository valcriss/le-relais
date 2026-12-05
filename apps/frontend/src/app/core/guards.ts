import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { AuthApi } from './api';
import { SessionService } from './session.service';
import { SessionStore } from './session.store';

async function isSetupClosed(api: AuthApi): Promise<boolean> {
  try {
    return (await api.setupStatus()).closed;
  } catch {
    return true; // en cas de doute, ne pas proposer l'assistant
  }
}

/** Page d'accueil : oriente vers l'installation, la connexion ou le centre de sécurité. */
export const homeGuard: CanActivateFn = async () => {
  // inject() n'est valable qu'avant le premier await.
  const router = inject(Router);
  const session = inject(SessionService);
  const store = inject(SessionStore);
  const api = inject(AuthApi);
  await session.refresh();
  const status = store.status();
  if (status === 'full') return router.createUrlTree(['/securite']);
  if (status === 'setup') return router.createUrlTree(['/installation']);
  return router.createUrlTree([(await isSetupClosed(api)) ? '/connexion' : '/installation']);
};

/** Routes d'administration : session complète exigée (le serveur reste l'autorité). */
export const authGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const session = inject(SessionService);
  const store = inject(SessionStore);
  if (store.status() === 'unknown') await session.refresh();
  return store.authenticated() ? true : router.createUrlTree(['/connexion']);
};

/** L'assistant n'est accessible que tant que l'installation n'est pas terminée. */
export const setupOpenGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const api = inject(AuthApi);
  return (await isSetupClosed(api)) ? router.createUrlTree(['/connexion']) : true;
};

/** Connexion : inutile si déjà connecté. */
export const anonymousGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const session = inject(SessionService);
  const store = inject(SessionStore);
  await session.refresh();
  return store.authenticated() ? router.createUrlTree(['/securite']) : true;
};

export const logoutGuard: CanActivateFn = async () => {
  const router = inject(Router);
  await inject(SessionService).logout();
  return router.createUrlTree(['/connexion']);
};
