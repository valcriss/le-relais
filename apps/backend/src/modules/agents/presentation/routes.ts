import { enrollmentCreateSchema, sourceCreateSchema, sourceUpdateSchema } from '@relais/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { OWNER, type Subject } from '../../folders/application/access.service.js';
import {
  type GuardDeps,
  authOf,
  originGuard,
  requireRecentAuth,
  requireSession,
} from '../../identity/presentation/guards.js';
import { auditActor } from '../../referents/application/access.service.js';
import type { ReferentAccess } from '../../referents/application/access.service.js';
import { referentGuard } from '../../referents/presentation/routes.js';
import type { AgentService } from '../application/agent.service.js';
import type { AgentBroker } from '../application/broker.js';
import type { OpenedRemote, SourceService } from '../application/source.service.js';

export interface AgentRoutesDeps extends GuardDeps {
  agents: AgentService;
  sources: SourceService;
  broker: AgentBroker;
  referentAccess: ReferentAccess;
  cookieSecure: boolean;
}

const idParam = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;
const pathQuery = {
  type: 'object',
  additionalProperties: false,
  properties: {
    path: { type: 'string', maxLength: 1024 },
    inline: { type: 'string', enum: ['0', '1'] },
  },
} as const;

const dispositionName = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

const actorOf = (req: FastifyRequest) => ({ ownerId: authOf(req).ownerId, correlationId: req.id });

/** Réponse de contenu distant : contenu non fiable, aucune ressource active, jamais mis en cache. */
function sendRemote(reply: FastifyReply, f: OpenedRemote, wantInline: boolean): FastifyReply {
  const inline = wantInline && f.previewable;
  const type = !inline
    ? 'application/octet-stream'
    : f.mimeType.startsWith('text/')
      ? `${f.mimeType}; charset=utf-8`
      : f.mimeType;
  const length = f.range ? f.range.end - f.range.start + 1 : f.size;
  reply
    .code(f.range ? 206 : 200)
    .header('content-type', type)
    .header(
      'content-disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${dispositionName(f.name)}`,
    )
    .header('content-length', String(length))
    .header('accept-ranges', 'bytes')
    .header('cache-control', 'private, no-store')
    .header('x-content-type-options', 'nosniff')
    .header(
      'content-security-policy',
      inline
        ? "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; " +
            "frame-ancestors 'self'"
        : "default-src 'none'; sandbox",
    );
  if (f.range) reply.header('content-range', `bytes ${f.range.start}-${f.range.end}/${f.size}`);
  return reply.send(f.stream);
}

function sendThumb(reply: FastifyReply, body: NodeJS.ReadableStream): FastifyReply {
  return reply
    .header('content-type', 'image/jpeg')
    .header('content-disposition', 'inline; filename="miniature.jpg"')
    .header('cache-control', 'private, no-store')
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', "default-src 'none'; sandbox")
    .send(body);
}

/**
 * Routes du lot 6 côté console : administration des agents (enrôlement, révocation), sources de fichiers par
 * dossier et navigation en lecture seule — pour l'administrateur et, par ACL de racine, les personnes de confiance.
 */
export function registerAgentRoutes(app: FastifyInstance, d: AgentRoutesDeps): void {
  const origin = originGuard(d);
  const asFull = requireSession(d, ['full']);
  const recent = requireRecentAuth(d);
  const write = [origin, asFull];
  const sensitive = [origin, asFull, recent];
  const asReferent = referentGuard({ access: d.referentAccess, cookieSecure: d.cookieSecure });
  const refSubject = (req: FastifyRequest): Subject => ({
    kind: 'trusted',
    trustedUserId: req.ref!.trustedUserId,
  });
  const refActor = (req: FastifyRequest) => ({
    ownerId: auditActor(req.ref!),
    correlationId: req.id,
  });
  const noStore = (reply: FastifyReply) => reply.header('cache-control', 'private, no-store');

  // ===== Agents =====
  app.get('/api/v1/agents', { preHandler: asFull }, async () => ({
    agents: await d.agents.list(),
  }));
  app.post<{ Body: { name: string } }>(
    '/api/v1/agents/enrollment',
    { schema: { body: enrollmentCreateSchema }, preHandler: sensitive },
    async (req, reply) => {
      noStore(reply);
      return reply.code(201).send(await d.agents.createEnrollment(req.body.name, actorOf(req)));
    },
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/agents/:id',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => d.agents.get(req.params.id),
  );
  app.post<{ Params: { id: string } }>(
    '/api/v1/agents/:id/revoke',
    { schema: { params: idParam }, preHandler: sensitive },
    async (req) => {
      const view = await d.agents.revoke(req.params.id, actorOf(req));
      // Les ordres en cours et les attentes de l'agent révoqué s'arrêtent immédiatement.
      d.broker.drop(req.params.id);
      return view;
    },
  );
  app.delete<{ Params: { id: string } }>(
    '/api/v1/agents/:id',
    { schema: { params: idParam }, preHandler: sensitive },
    async (req, reply) => {
      await d.agents.remove(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );

  // ===== Sources (administrateur) =====
  app.get<{ Params: { id: string } }>(
    '/api/v1/folders/:id/sources',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => ({ sources: await d.sources.forFolder(OWNER, req.params.id) }),
  );
  app.post<{
    Params: { id: string };
    Body: { name: string; agentId: string; resourceId: string; subPath?: string };
  }>(
    '/api/v1/folders/:id/sources',
    { schema: { params: idParam, body: sourceCreateSchema }, preHandler: write },
    async (req, reply) =>
      reply.code(201).send(await d.sources.create(req.params.id, req.body, actorOf(req))),
  );
  app.patch<{ Params: { id: string }; Body: { name?: string; subPath?: string } }>(
    '/api/v1/sources/:id',
    { schema: { params: idParam, body: sourceUpdateSchema }, preHandler: write },
    async (req) => d.sources.update(req.params.id, req.body, actorOf(req)),
  );
  app.delete<{ Params: { id: string } }>(
    '/api/v1/sources/:id',
    { schema: { params: idParam }, preHandler: write },
    async (req, reply) => {
      await d.sources.remove(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/v1/sources/:id/list',
    { schema: { params: idParam, querystring: pathQuery }, preHandler: asFull },
    async (req, reply) => {
      noStore(reply);
      return d.sources.browse(OWNER, req.params.id, req.query.path ?? '', actorOf(req));
    },
  );
  app.get<{ Params: { id: string }; Querystring: { path?: string; inline?: string } }>(
    '/api/v1/sources/:id/content',
    { schema: { params: idParam, querystring: pathQuery }, preHandler: asFull },
    async (req, reply) => {
      const range = req.headers.range;
      const ac = new AbortController();
      reply.raw.once('close', () => ac.abort());
      const f = await d.sources.open(
        OWNER,
        req.params.id,
        req.query.path ?? '',
        typeof range === 'string' ? range : undefined,
        actorOf(req),
        ac.signal,
      );
      return sendRemote(reply, f, req.query.inline === '1');
    },
  );
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/v1/sources/:id/thumb',
    { schema: { params: idParam, querystring: pathQuery }, preHandler: asFull },
    async (req, reply) => {
      const ac = new AbortController();
      reply.raw.once('close', () => ac.abort());
      return sendThumb(
        reply,
        await d.sources.thumbnail(OWNER, req.params.id, req.query.path ?? '', ac.signal),
      );
    },
  );

  // ===== Sources (personnes de confiance : lecture, téléchargement et miniatures, jamais d'aperçu actif) =====
  app.get<{ Params: { id: string } }>(
    '/api/v1/referent/folders/:id/sources',
    { schema: { params: idParam }, preHandler: asReferent },
    async (req, reply) => {
      noStore(reply);
      return { sources: await d.sources.forFolder(refSubject(req), req.params.id) };
    },
  );
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/v1/referent/sources/:id/list',
    { schema: { params: idParam, querystring: pathQuery }, preHandler: asReferent },
    async (req, reply) => {
      noStore(reply);
      return d.sources.browse(refSubject(req), req.params.id, req.query.path ?? '', refActor(req));
    },
  );
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/v1/referent/sources/:id/content',
    { schema: { params: idParam, querystring: pathQuery }, preHandler: asReferent },
    async (req, reply) => {
      const range = req.headers.range;
      const ac = new AbortController();
      reply.raw.once('close', () => ac.abort());
      const f = await d.sources.open(
        refSubject(req),
        req.params.id,
        req.query.path ?? '',
        typeof range === 'string' ? range : undefined,
        refActor(req),
        ac.signal,
      );
      // Téléchargement en pièce jointe uniquement (comme les documents internes côté personnes de confiance).
      return sendRemote(reply, f, false);
    },
  );
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/v1/referent/sources/:id/thumb',
    { schema: { params: idParam, querystring: pathQuery }, preHandler: asReferent },
    async (req, reply) => {
      const ac = new AbortController();
      reply.raw.once('close', () => ac.abort());
      return sendThumb(
        reply,
        await d.sources.thumbnail(refSubject(req), req.params.id, req.query.path ?? '', ac.signal),
      );
    },
  );
}
