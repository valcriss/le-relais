import {
  type ComplementaryTaskInput,
  type OtpAction,
  type TaskDefinitionInput,
  type TaskStatus,
  type TrustedProfileRequest,
  codeBodySchema,
  complementaryTaskSchema,
  otpRequestSchema,
  taskCommentSchema,
  taskDefinitionCreateSchema,
  taskDefinitionUpdateSchema,
  taskStatusSchema,
  tokenBodySchema,
  trustedEmailSchema,
  trustedProfileSchema,
} from '@relais/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { forbidden, unauthorized } from '../../../shared/errors.js';
import {
  type GuardDeps,
  authOf,
  originGuard,
  requireRecentAuth,
  requireSession,
} from '../../identity/presentation/guards.js';
import type { ReferentAccess, RefSession } from '../application/access.service.js';
import type { ExportService } from '../application/export.service.js';
import type { SpaceService } from '../application/space.service.js';
import type { TaskService } from '../application/task.service.js';
import type { TrustedService } from '../application/trusted.service.js';

export const REFERENT_COOKIE_SECURE = '__Host-relais_referent';
export const REFERENT_COOKIE_PLAIN = 'relais_referent';

declare module 'fastify' {
  interface FastifyRequest {
    ref?: RefSession;
    refToken?: string;
  }
}

export interface ReferentDeps extends GuardDeps {
  trusted: TrustedService;
  access: ReferentAccess;
  space: SpaceService;
  exports: ExportService;
  tasks: TaskService;
  cookieSecure: boolean;
  publicRateLimit: number;
}

const idParam = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;
const idsParam = {
  type: 'object',
  required: ['id', 'emailId'],
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 64 },
    emailId: { type: 'string', minLength: 1, maxLength: 64 },
  },
} as const;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const dispositionName = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

export const referentCookieName = (secure: boolean) =>
  secure ? REFERENT_COOKIE_SECURE : REFERENT_COOKIE_PLAIN;

/** Session de personne de confiance valide (plan actif, lien actif, durées) + CSRF des mutations. */
export function referentGuard(d: { access: ReferentAccess; cookieSecure: boolean }) {
  const cookieName = referentCookieName(d.cookieSecure);
  return async (req: FastifyRequest): Promise<void> => {
    const token = req.cookies[cookieName];
    const session = token ? await d.access.authenticate(token) : null;
    if (!token || !session) throw unauthorized();
    if (MUTATING.has(req.method)) {
      const header = req.headers['x-csrf-token'];
      if (!d.access.checkCsrf(token, typeof header === 'string' ? header : undefined))
        throw forbidden('csrf_invalid');
    }
    req.ref = session;
    req.refToken = token;
  };
}

const actorOf = (req: FastifyRequest) => ({ ownerId: authOf(req).ownerId, correlationId: req.id });
const refOf = (req: FastifyRequest): RefSession => {
  if (!req.ref) throw unauthorized();
  return req.ref;
};

/**
 * Routes du lot 5 : administration des personnes de confiance (session administrateur, réauthentification pour
 * les actions sur les accès) et espace des personnes de confiance (session dédiée, refus par défaut).
 */
export function registerReferentRoutes(app: FastifyInstance, d: ReferentDeps): void {
  const origin = originGuard(d);
  const asFull = requireSession(d, ['full']);
  const recent = requireRecentAuth(d);
  const write = [origin, asFull];
  const sensitive = [origin, asFull, recent];
  const cookieName = referentCookieName(d.cookieSecure);
  const publicLimit = { config: { rateLimit: { max: d.publicRateLimit, timeWindow: '1 minute' } } };

  const asReferent = referentGuard(d);
  const referentWrite = [origin, asReferent];
  const noStore = (reply: FastifyReply) => reply.header('cache-control', 'private, no-store');

  // ===== Administration =====
  app.get<{ Params: { id: string } }>(
    '/api/v1/trusted-users/:id',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => d.trusted.detail(req.params.id),
  );
  app.patch<{ Params: { id: string }; Body: TrustedProfileRequest }>(
    '/api/v1/trusted-users/:id',
    { schema: { params: idParam, body: trustedProfileSchema }, preHandler: write },
    async (req) => d.trusted.updateProfile(req.params.id, req.body, actorOf(req)),
  );
  app.post<{ Params: { id: string }; Body: { email: string } }>(
    '/api/v1/trusted-users/:id/emails',
    { schema: { params: idParam, body: trustedEmailSchema }, preHandler: write },
    async (req, reply) =>
      reply.code(201).send(await d.trusted.addEmail(req.params.id, req.body.email, actorOf(req))),
  );
  app.post<{ Params: { id: string; emailId: string } }>(
    '/api/v1/trusted-users/:id/emails/:emailId/resend',
    { schema: { params: idsParam }, preHandler: write },
    async (req, reply) => {
      await d.trusted.resendCode(req.params.id, req.params.emailId, actorOf(req));
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { id: string; emailId: string }; Body: { code: string } }>(
    '/api/v1/trusted-users/:id/emails/:emailId/verify',
    { schema: { params: idsParam, body: codeBodySchema }, preHandler: write },
    async (req) =>
      d.trusted.verifyEmail(req.params.id, req.params.emailId, req.body.code, actorOf(req)),
  );
  app.delete<{ Params: { id: string; emailId: string } }>(
    '/api/v1/trusted-users/:id/emails/:emailId',
    { schema: { params: idsParam }, preHandler: sensitive },
    async (req, reply) => {
      await d.trusted.removeEmail(req.params.id, req.params.emailId, actorOf(req));
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { id: string; emailId: string } }>(
    '/api/v1/trusted-users/:id/emails/:emailId/link/regenerate',
    { schema: { params: idsParam }, preHandler: sensitive },
    async (req) => d.trusted.regenerateLink(req.params.id, req.params.emailId, actorOf(req)),
  );
  app.post<{ Params: { id: string; emailId: string } }>(
    '/api/v1/trusted-users/:id/emails/:emailId/link/revoke',
    { schema: { params: idsParam }, preHandler: sensitive },
    async (req) => d.trusted.revokeLink(req.params.id, req.params.emailId, actorOf(req)),
  );
  app.post<{ Params: { id: string } }>(
    '/api/v1/trusted-users/:id/revoke-sessions',
    { schema: { params: idParam }, preHandler: sensitive },
    async (req) => ({ revoked: await d.trusted.revokeSessions(req.params.id, actorOf(req)) }),
  );

  // Tâches préparées
  app.get<{ Params: { id: string } }>(
    '/api/v1/folders/:id/tasks',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => ({ tasks: await d.tasks.listDefinitions(req.params.id) }),
  );
  app.post<{ Params: { id: string }; Body: TaskDefinitionInput }>(
    '/api/v1/folders/:id/tasks',
    { schema: { params: idParam, body: taskDefinitionCreateSchema }, preHandler: write },
    async (req, reply) =>
      reply.code(201).send(await d.tasks.createDefinition(req.params.id, req.body, actorOf(req))),
  );
  app.patch<{ Params: { id: string }; Body: Partial<TaskDefinitionInput> }>(
    '/api/v1/task-definitions/:id',
    { schema: { params: idParam, body: taskDefinitionUpdateSchema }, preHandler: write },
    async (req) => d.tasks.updateDefinition(req.params.id, req.body, actorOf(req)),
  );
  app.delete<{ Params: { id: string } }>(
    '/api/v1/task-definitions/:id',
    { schema: { params: idParam }, preHandler: write },
    async (req, reply) => {
      await d.tasks.deleteDefinition(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );
  app.get('/api/v1/activations/latest/tasks', { preHandler: asFull }, async () => {
    const id = await d.tasks.latestActivationId();
    return { tasks: id ? await d.tasks.list({ kind: 'owner' }, id) : [] };
  });

  // ===== Espace des personnes de confiance =====
  app.post<{ Body: { token: string } }>(
    '/api/v1/referent/exchange',
    { schema: { body: tokenBodySchema }, preHandler: origin, ...publicLimit },
    async (req, reply) => {
      const issued = await d.access.exchange(req.body.token, {
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        correlationId: req.id,
      });
      reply.setCookie(cookieName, issued.token, {
        httpOnly: true,
        secure: d.cookieSecure,
        sameSite: 'strict',
        path: '/',
        maxAge: Math.floor(issued.maxAgeMs / 1000),
      });
      noStore(reply).header('referrer-policy', 'no-referrer');
      return issued.info;
    },
  );
  app.get('/api/v1/referent/session', { preHandler: asReferent }, async (req, reply) => {
    noStore(reply);
    return d.access.describe(req.refToken!, refOf(req));
  });
  app.post('/api/v1/referent/logout', { preHandler: referentWrite }, async (req, reply) => {
    await d.access.logout(refOf(req), req.id);
    reply.clearCookie(cookieName, {
      path: '/',
      secure: d.cookieSecure,
      httpOnly: true,
      sameSite: 'strict',
    });
    return reply.code(204).send();
  });

  app.get('/api/v1/referent/dashboard', { preHandler: asReferent }, async (req, reply) => {
    const s = refOf(req);
    const info = await d.access.describe(req.refToken!, s);
    noStore(reply);
    return {
      ownerFirstName: info.ownerFirstName,
      activatedAt: info.activatedAt,
      ...(await d.tasks.dashboard(s)),
    };
  });

  app.get<{ Querystring: { search?: string } }>(
    '/api/v1/referent/folders',
    {
      preHandler: asReferent,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { search: { type: 'string', maxLength: 100 } },
        },
      },
    },
    async (req, reply) => {
      noStore(reply);
      return { folders: await d.space.listFolders(refOf(req), req.query.search) };
    },
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/referent/folders/:id',
    { schema: { params: idParam }, preHandler: asReferent },
    async (req, reply) => {
      noStore(reply);
      return d.space.folder(refOf(req), req.params.id);
    },
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/referent/folders/:id/procedures',
    { schema: { params: idParam }, preHandler: asReferent },
    async (req) => ({ procedures: await d.space.procedureList(refOf(req), req.params.id) }),
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/referent/folders/:id/contacts',
    { schema: { params: idParam }, preHandler: asReferent },
    async (req) => ({ contacts: await d.space.contactList(refOf(req), req.params.id) }),
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/referent/folders/:id/documents',
    { schema: { params: idParam }, preHandler: asReferent },
    async (req) => ({ documents: await d.space.documentList(refOf(req), req.params.id) }),
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/referent/documents/:id/content',
    { schema: { params: idParam }, preHandler: asReferent },
    async (req, reply) => {
      const range = req.headers.range;
      const {
        doc,
        stream,
        range: part,
      } = await d.space.openDocument(
        refOf(req),
        req.params.id,
        typeof range === 'string' ? range : undefined,
        req.id,
      );
      const length = part ? part.end - part.start + 1 : doc.size;
      reply
        .code(part ? 206 : 200)
        .header('content-type', 'application/octet-stream')
        .header('content-disposition', `attachment; filename*=UTF-8''${dispositionName(doc.name)}`)
        .header('content-length', String(length))
        .header('accept-ranges', 'bytes')
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox");
      if (part) reply.header('content-range', `bytes ${part.start}-${part.end}/${doc.size}`);
      return reply.send(stream);
    },
  );
  app.get<{ Querystring: { q: string } }>(
    '/api/v1/referent/search',
    {
      preHandler: asReferent,
      schema: {
        querystring: {
          type: 'object',
          required: ['q'],
          additionalProperties: false,
          properties: { q: { type: 'string', minLength: 1, maxLength: 100 } },
        },
      },
    },
    async (req, reply) => {
      noStore(reply);
      return d.space.search(refOf(req), req.query.q);
    },
  );
  app.get('/api/v1/referent/directory', { preHandler: asReferent }, async (req) => ({
    people: await d.space.directory(refOf(req)),
  }));

  // Tâches
  app.get<{
    Querystring: { folderId?: string; status?: TaskStatus; priority?: string; mine?: string };
  }>(
    '/api/v1/referent/tasks',
    {
      preHandler: asReferent,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            folderId: { type: 'string', maxLength: 64 },
            status: {
              type: 'string',
              enum: ['TODO', 'IN_PROGRESS', 'WAITING', 'BLOCKED', 'DONE', 'DROPPED'],
            },
            priority: { type: 'string', enum: ['low', 'normal', 'high', 'critical'] },
            mine: { type: 'string', enum: ['0', '1'] },
          },
        },
      },
    },
    async (req, reply) => {
      const s = refOf(req);
      const q = req.query;
      noStore(reply);
      return {
        tasks: await d.tasks.list(
          { kind: 'trusted', trustedUserId: s.trustedUserId },
          s.activationId,
          {
            ...(q.folderId ? { folderId: q.folderId } : {}),
            ...(q.status ? { status: q.status } : {}),
            ...(q.priority ? { priority: q.priority } : {}),
            mine: q.mine === '1',
          },
        ),
      };
    },
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/referent/tasks/:id',
    { schema: { params: idParam }, preHandler: asReferent },
    async (req) => {
      const s = refOf(req);
      return d.tasks.get(
        { kind: 'trusted', trustedUserId: s.trustedUserId },
        s.activationId,
        req.params.id,
      );
    },
  );
  app.patch<{ Params: { id: string }; Body: { status: TaskStatus } }>(
    '/api/v1/referent/tasks/:id/status',
    { schema: { params: idParam, body: taskStatusSchema }, preHandler: referentWrite },
    async (req) => d.tasks.setStatus(refOf(req), req.params.id, req.body.status, req.id),
  );
  app.post<{ Params: { id: string }; Body: { comment: string } }>(
    '/api/v1/referent/tasks/:id/comments',
    { schema: { params: idParam, body: taskCommentSchema }, preHandler: referentWrite },
    async (req) => d.tasks.comment(refOf(req), req.params.id, req.body.comment, req.id),
  );
  app.post<{ Params: { id: string }; Body: ComplementaryTaskInput }>(
    '/api/v1/referent/folders/:id/tasks',
    { schema: { params: idParam, body: complementaryTaskSchema }, preHandler: referentWrite },
    async (req, reply) =>
      reply
        .code(201)
        .send(await d.tasks.createComplementary(refOf(req), req.params.id, req.body, req.id)),
  );

  // Code à usage unique et export documentaire
  app.post<{ Body: { action: OtpAction } }>(
    '/api/v1/referent/otp/request',
    { schema: { body: otpRequestSchema }, preHandler: referentWrite, ...publicLimit },
    async (req, reply) => {
      await d.access.requestOtp(refOf(req), req.body.action, req.id);
      return reply.code(204).send();
    },
  );
  app.post<{ Body: { code: string } }>(
    '/api/v1/referent/otp/verify',
    { schema: { body: codeBodySchema }, preHandler: referentWrite, ...publicLimit },
    async (req, reply) => {
      await d.access.verifyOtp(refOf(req), req.body.code, req.id);
      return reply.code(204).send();
    },
  );
  app.post<{ Body: { folderId?: string } }>(
    '/api/v1/referent/exports',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: { folderId: { type: 'string', minLength: 1, maxLength: 64 } },
        },
      },
      preHandler: referentWrite,
    },
    async (req, reply) => {
      const zip = await d.exports.build(refOf(req), req.body.folderId ?? null, req.id);
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', 'attachment; filename="export-documentaire.zip"')
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .send(zip);
    },
  );
}
