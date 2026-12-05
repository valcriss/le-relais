import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { ReferentApi, ReferentStore } from './referent-api';

/** Espace référent : session par lien exigée (le serveur revérifie à chaque requête). */
export const referentGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const store = inject(ReferentStore);
  const api = inject(ReferentApi);
  if (store.session()) return true;
  return (await api.restore()) ? true : router.createUrlTree(['/acces/terminee']);
};

export const referentLogoutGuard: CanActivateFn = async () => {
  const router = inject(Router);
  await inject(ReferentApi)
    .logout()
    .catch(() => undefined);
  return router.createUrlTree(['/acces/terminee']);
};
