/** Erreur applicative portant un statut HTTP et un code stable ; le message est sans détail sensible. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const unauthorized = () => new AppError(401, 'unauthorized', 'Authentification requise.');
export const invalidCredentials = () =>
  new AppError(401, 'invalid_credentials', 'Identifiants ou code invalides.');
export const forbidden = (code = 'forbidden') => new AppError(403, code, 'Accès refusé.');
export const notFound = () => new AppError(404, 'not_found', 'Ressource introuvable.');
export const conflict = (code: string, message: string) => new AppError(409, code, message);
export const validation = (message: string) => new AppError(422, 'validation_error', message);
export const tooManyAttempts = () =>
  new AppError(429, 'too_many_attempts', 'Trop de tentatives, réessayez plus tard.');
