import type { SessionStage } from '@relais/contracts';
import type { FastifyRequest } from 'fastify';
import { forbidden, unauthorized } from '../../../shared/errors.js';
import type { ActiveSession, SessionService } from '../application/session.service.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: ActiveSession;
  }
}

export const SESSION_COOKIE_SECURE = '__Host-relais_session';
export const SESSION_COOKIE_PLAIN = 'relais_session';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface GuardDeps {
  sessions: SessionService;
  cookieName: string;
  publicOrigin: string;
}

/**
 * Protection CSRF des mutations : en-tête Origin (s'il est présent) identique à l'origine publique,
 * corps JSON uniquement (imposé par Fastify), cookie SameSite=Strict.
 */
export function originGuard(deps: GuardDeps) {
  return async (req: FastifyRequest): Promise<void> => {
    if (!MUTATING.has(req.method)) return;
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== deps.publicOrigin) throw forbidden('origin_refused');
  };
}

/** Exige une session valide à l'un des niveaux donnés, et le jeton CSRF pour les mutations. */
export function requireSession(deps: GuardDeps, stages: SessionStage[]) {
  return async (req: FastifyRequest): Promise<void> => {
    const token = req.cookies[deps.cookieName];
    const session = token ? await deps.sessions.authenticate(token) : null;
    if (!session) throw unauthorized();
    if (!stages.includes(session.stage)) throw forbidden('stage_refused');
    if (MUTATING.has(req.method)) {
      const header = req.headers['x-csrf-token'];
      if (!deps.sessions.checkCsrf(session, typeof header === 'string' ? header : undefined)) {
        throw forbidden('csrf_invalid');
      }
    }
    req.auth = session;
  };
}

/** Action sensible : exige une réauthentification récente (à enchaîner après requireSession). */
export function requireRecentAuth(deps: GuardDeps) {
  return async (req: FastifyRequest): Promise<void> => {
    if (!req.auth || !deps.sessions.hasRecentAuth(req.auth)) throw forbidden('reauth_required');
  };
}

/** Session authentifiée de la requête : n'échoue que si une route oublie son garde (refus par défaut). */
export function authOf(req: FastifyRequest): ActiveSession {
  if (!req.auth) throw unauthorized();
  return req.auth;
}
