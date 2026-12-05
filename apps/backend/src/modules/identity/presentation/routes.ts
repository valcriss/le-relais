import {
  codeSchema,
  loginSchema,
  passkeyVerifySchema,
  setupStartSchema,
  type CodeRequest,
  type LoginRequest,
  type LoginResponse,
  type PasskeyOptionsResponse,
  type PasskeyVerifyRequest,
  type SessionInfo,
  type SetupStartRequest,
} from '@relais/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { notFound } from '../../../shared/errors.js';
import type { AuditService } from '../application/audit.service.js';
import type { AuthService, RequestContext } from '../application/auth.service.js';
import type { LockdownService } from '../application/lockdown.service.js';
import type { LoginHistoryService } from '../application/login-history.service.js';
import type { PasskeyService } from '../application/passkey.service.js';
import type { RecoveryCodeService } from '../application/recovery-code.service.js';
import type { IssuedSession } from '../application/session.service.js';
import type { SetupService } from '../application/setup.service.js';
import {
  type GuardDeps,
  authOf,
  originGuard,
  requireRecentAuth,
  requireSession,
} from './guards.js';

export interface IdentityDeps extends GuardDeps {
  auth: AuthService;
  setup: SetupService;
  audit: AuditService;
  passkeys: PasskeyService;
  recoveryCodes: RecoveryCodeService;
  history: LoginHistoryService;
  lockdown: LockdownService;
  cookieSecure: boolean;
  authRateLimit: number;
}

const ctx = (req: FastifyRequest): RequestContext => ({
  correlationId: req.id,
  userAgent: req.headers['user-agent'],
  ip: req.ip,
});

export function registerIdentityRoutes(app: FastifyInstance, d: IdentityDeps): void {
  // Limites par route : le verrouillage de compte (base) complète ce limiteur par IP.
  const strict = { config: { rateLimit: { max: d.authRateLimit, timeWindow: '1 minute' } } };
  const setCookie = (reply: FastifyReply, s: IssuedSession) =>
    reply.setCookie(d.cookieName, s.token, {
      httpOnly: true,
      secure: d.cookieSecure,
      sameSite: 'strict',
      path: '/',
      maxAge: Math.floor(s.maxAgeMs / 1000),
    });
  const clearCookie = (reply: FastifyReply) =>
    reply.clearCookie(d.cookieName, {
      path: '/',
      secure: d.cookieSecure,
      httpOnly: true,
      sameSite: 'strict',
    });

  const origin = originGuard(d);
  const asSetup = requireSession(d, ['setup']);
  const asPending = requireSession(d, ['mfa_pending']);
  const asFull = requireSession(d, ['full']);
  const recentAuth = requireRecentAuth(d);
  const anyStage = requireSession(d, ['setup', 'mfa_pending', 'full']);

  // --- Assistant d'installation (inutilisable une fois terminé : 404) ---
  app.post<{ Body: SetupStartRequest }>(
    '/api/v1/setup/start',
    { schema: { body: setupStartSchema }, preHandler: origin, ...strict },
    async (req, reply) => {
      const { session, body } = await d.setup.start(req.body, ctx(req));
      setCookie(reply, session);
      return { ...body, csrfToken: session.csrfToken };
    },
  );

  app.post<{ Body: CodeRequest }>(
    '/api/v1/setup/totp',
    { schema: { body: codeSchema }, preHandler: [origin, asSetup], ...strict },
    async (req, reply) => {
      const auth = authOf(req);
      await d.setup.confirmTotp(auth, req.body.code, ctx(req));
      return reply.code(204).send();
    },
  );

  app.get('/api/v1/setup/status', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return { closed: await d.setup.isClosed() };
  });

  app.get('/api/v1/setup/progress', { preHandler: asSetup }, async (req) =>
    d.setup.progress(authOf(req)),
  );

  app.post(
    '/api/v1/setup/passkey/options',
    { preHandler: [origin, asSetup], ...strict },
    async (req): Promise<PasskeyOptionsResponse> => ({
      options: await d.setup.passkeyOptions(authOf(req)),
    }),
  );

  app.post<{ Body: PasskeyVerifyRequest }>(
    '/api/v1/setup/passkey/verify',
    { schema: { body: passkeyVerifySchema }, preHandler: [origin, asSetup], ...strict },
    async (req) => d.setup.passkeyVerify(authOf(req), req.body.response, req.body.name, ctx(req)),
  );

  app.post(
    '/api/v1/setup/recovery-codes',
    { preHandler: [origin, asSetup], ...strict },
    async (req, reply) => {
      reply.header('cache-control', 'no-store');
      return { codes: await d.setup.generateRecoveryCodes(authOf(req), ctx(req)) };
    },
  );

  app.post(
    '/api/v1/setup/complete',
    { preHandler: [origin, asSetup], ...strict },
    async (req, reply) => {
      const s = await d.setup.complete(authOf(req), ctx(req));
      setCookie(reply, s);
      return { csrfToken: s.csrfToken };
    },
  );

  // --- Session et connexion ---
  app.get('/api/v1/auth/session', async (req, reply): Promise<SessionInfo> => {
    const token = req.cookies[d.cookieName];
    const session = token ? await d.sessions.authenticate(token) : null;
    reply.header('cache-control', 'no-store');
    return session && token
      ? {
          authenticated: session.stage === 'full',
          stage: session.stage,
          csrfToken: d.sessions.csrfFor(token),
        }
      : { authenticated: false };
  });

  app.post<{ Body: LoginRequest }>(
    '/api/v1/auth/login',
    { schema: { body: loginSchema }, preHandler: origin, ...strict },
    async (req, reply): Promise<LoginResponse> => {
      const s = await d.auth.login(req.body.email, req.body.password, ctx(req));
      setCookie(reply, s);
      return {
        mfaRequired: true,
        methods: ['totp', 'passkey', 'recovery'],
        csrfToken: s.csrfToken,
      };
    },
  );

  app.post<{ Body: CodeRequest }>(
    '/api/v1/auth/totp',
    { schema: { body: codeSchema }, preHandler: [origin, asPending], ...strict },
    async (req, reply) => {
      const auth = authOf(req);
      const s = await d.auth.verifyTotpLogin(auth, req.body.code, ctx(req));
      setCookie(reply, s);
      return { csrfToken: s.csrfToken };
    },
  );

  app.post(
    '/api/v1/auth/passkey/options',
    { preHandler: [origin, asPending], ...strict },
    async (req): Promise<PasskeyOptionsResponse> => ({
      options: await d.passkeys.authenticationOptions(authOf(req)),
    }),
  );

  app.post<{ Body: PasskeyVerifyRequest }>(
    '/api/v1/auth/passkey/verify',
    { schema: { body: passkeyVerifySchema }, preHandler: [origin, asPending], ...strict },
    async (req, reply) => {
      const s = await d.auth.verifyPasskeyLogin(authOf(req), req.body.response, ctx(req));
      setCookie(reply, s);
      return { csrfToken: s.csrfToken };
    },
  );

  app.post<{ Body: CodeRequest }>(
    '/api/v1/auth/recovery',
    { schema: { body: codeSchema }, preHandler: [origin, asPending], ...strict },
    async (req, reply) => {
      const auth = authOf(req);
      const s = await d.auth.verifyRecoveryLogin(auth, req.body.code, ctx(req));
      setCookie(reply, s);
      return { csrfToken: s.csrfToken };
    },
  );

  app.post<{ Body: CodeRequest }>(
    '/api/v1/auth/step-up',
    { schema: { body: codeSchema }, preHandler: [origin, asFull], ...strict },
    async (req, reply) => {
      const auth = authOf(req);
      await d.auth.stepUp(auth, req.body.code, ctx(req));
      return reply.code(204).send();
    },
  );

  app.post('/api/v1/auth/logout', { preHandler: [origin, anyStage] }, async (req, reply) => {
    const auth = authOf(req);
    await d.sessions.revoke(auth.id);
    await d.audit.record({
      actor: auth.ownerId,
      type: 'auth.logout',
      result: 'success',
      correlationId: req.id,
    });
    clearCookie(reply);
    return reply.code(204).send();
  });

  // --- Gestion des sessions (administrateur) ---
  app.get('/api/v1/auth/sessions', { preHandler: asFull }, async (req) => {
    const auth = authOf(req);
    return d.sessions.list(auth.ownerId, auth.id);
  });

  app.delete<{ Params: { id: string } }>(
    '/api/v1/auth/sessions/:id',
    { preHandler: [origin, asFull, recentAuth] },
    async (req, reply) => {
      const auth = authOf(req);
      if (!(await d.sessions.revokeOwned(auth.ownerId, req.params.id))) throw notFound();
      await d.audit.record({
        actor: auth.ownerId,
        type: 'auth.session.revoke',
        result: 'success',
        correlationId: req.id,
        resource: req.params.id,
      });
      return reply.code(204).send();
    },
  );

  app.post(
    '/api/v1/auth/sessions/revoke-all',
    { preHandler: [origin, asFull, recentAuth] },
    async (req, reply) => {
      const auth = authOf(req);
      const count = await d.sessions.revokeAllExcept(auth.ownerId, auth.id);
      await d.audit.record({
        actor: auth.ownerId,
        type: 'auth.session.revoke-all',
        result: 'success',
        correlationId: req.id,
        metadata: { count },
      });
      return reply.code(200).send({ revoked: count });
    },
  );

  // --- Passkeys (gestion) : l'ajout et la suppression exigent une réauthentification récente ---
  app.get('/api/v1/auth/passkeys', { preHandler: asFull }, async (req) =>
    d.passkeys.list(authOf(req).ownerId),
  );

  app.post(
    '/api/v1/auth/passkeys/options',
    { preHandler: [origin, asFull, recentAuth], ...strict },
    async (req): Promise<PasskeyOptionsResponse> => ({
      options: await d.passkeys.registrationOptions(authOf(req)),
    }),
  );

  app.post<{ Body: PasskeyVerifyRequest }>(
    '/api/v1/auth/passkeys/verify',
    { schema: { body: passkeyVerifySchema }, preHandler: [origin, asFull, recentAuth], ...strict },
    async (req) =>
      d.passkeys.finishRegistration(authOf(req), req.body.response, req.body.name, ctx(req)),
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/auth/passkeys/:id',
    { preHandler: [origin, asFull, recentAuth] },
    async (req, reply) => {
      await d.passkeys.remove(authOf(req).ownerId, req.params.id, ctx(req));
      return reply.code(204).send();
    },
  );

  // --- Codes de secours ---
  app.get('/api/v1/auth/recovery-codes', { preHandler: asFull }, async (req) =>
    d.recoveryCodes.status(authOf(req).ownerId),
  );

  app.post(
    '/api/v1/auth/recovery-codes/regenerate',
    { preHandler: [origin, asFull, recentAuth], ...strict },
    async (req, reply) => {
      reply.header('cache-control', 'no-store');
      return { codes: await d.recoveryCodes.regenerate(authOf(req).ownerId, ctx(req)) };
    },
  );

  // --- Historique des connexions ---
  app.get('/api/v1/auth/login-history', { preHandler: asFull }, async (req) =>
    d.history.list(authOf(req).ownerId),
  );

  // --- Verrouillage d'urgence ---
  app.get('/api/v1/security/lockdown', { preHandler: asFull }, async () => d.lockdown.status());

  app.post('/api/v1/security/lockdown', { preHandler: [origin, asFull, recentAuth] }, async (req) =>
    d.lockdown.activate(authOf(req), ctx(req)),
  );

  app.delete(
    '/api/v1/security/lockdown',
    { preHandler: [origin, asFull, recentAuth] },
    async (req) => d.lockdown.lift(authOf(req).ownerId, ctx(req)),
  );
}
