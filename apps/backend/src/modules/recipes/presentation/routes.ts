import {
  archiveProtectSchema,
  destinationCreateSchema,
  recipeCreateSchema,
  recipeUpdateSchema,
  shareCreateSchema,
  type RecipeDefinition,
  type RecipeInput,
} from '@relais/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  type GuardDeps,
  authOf,
  originGuard,
  requireRecentAuth,
  requireSession,
} from '../../identity/presentation/guards.js';
import type { ArchiveService, OpenedArchive } from '../application/archive.service.js';
import type { RecipeService } from '../application/recipe.service.js';
import type { ShareService } from '../application/share.service.js';

export interface RecipeRoutesDeps extends GuardDeps {
  recipes: RecipeService;
  archives: ArchiveService;
  shares: ShareService;
  /** Requêtes par minute et par adresse sur les liens publics de partage. */
  publicRateLimit: number;
}

const idParam = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;
const tokenParam = {
  type: 'object',
  required: ['token'],
  properties: { token: { type: 'string', pattern: '^[A-Za-z0-9_-]{20,100}$' } },
} as const;
const downloadQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { copy: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;

const dispositionName = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

const actorOf = (req: FastifyRequest) => ({ ownerId: authOf(req).ownerId, correlationId: req.id });

/** Archive en pièce jointe : contenu opaque, jamais interprété par le navigateur, jamais mis en cache. */
function sendArchive(reply: FastifyReply, f: OpenedArchive): FastifyReply {
  const length = f.range ? f.range.end - f.range.start + 1 : f.size;
  reply
    .code(f.range ? 206 : 200)
    .header('content-type', 'application/octet-stream')
    .header('content-disposition', `attachment; filename*=UTF-8''${dispositionName(f.name)}`)
    .header('content-length', String(length))
    .header('accept-ranges', 'bytes')
    .header('cache-control', 'private, no-store')
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', "default-src 'none'; sandbox");
  if (f.range) reply.header('content-range', `bytes ${f.range.start}-${f.range.end}/${f.size}`);
  return reply.send(f.stream);
}

/**
 * Routes du lot 7 : recettes, exécutions, archives, destinations et partages. Réservées à l'administrateur
 * (session complète) ; les actions sensibles exigent une ré-authentification récente. Seuls les liens de partage
 * sont publics (jeton secret, durée et quota bornés, limités en débit).
 */
export function registerRecipeRoutes(app: FastifyInstance, d: RecipeRoutesDeps): void {
  const origin = originGuard(d);
  const asFull = requireSession(d, ['full']);
  const recent = requireRecentAuth(d);
  const write = [origin, asFull];
  const sensitive = [origin, asFull, recent];
  const noStore = (reply: FastifyReply) => reply.header('cache-control', 'private, no-store');
  const abortOnClose = (reply: FastifyReply) => {
    const ac = new AbortController();
    reply.raw.once('close', () => ac.abort());
    return ac.signal;
  };

  // ===== Destinations =====
  app.get('/api/v1/destinations', { preHandler: asFull }, async () => ({
    destinations: await d.archives.destinations(),
  }));
  app.post<{ Body: { name: string; agentId: string; resourceId: string } }>(
    '/api/v1/destinations',
    { schema: { body: destinationCreateSchema }, preHandler: write },
    async (req, reply) =>
      reply.code(201).send(await d.archives.createDestination(req.body, actorOf(req))),
  );
  app.delete<{ Params: { id: string } }>(
    '/api/v1/destinations/:id',
    { schema: { params: idParam }, preHandler: write },
    async (req, reply) => {
      await d.archives.removeDestination(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );

  // ===== Recettes =====
  app.get<{ Params: { id: string } }>(
    '/api/v1/folders/:id/recipes',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => ({ recipes: await d.recipes.forFolder(req.params.id) }),
  );
  app.post<{ Params: { id: string }; Body: RecipeInput }>(
    '/api/v1/folders/:id/recipes',
    { schema: { params: idParam, body: recipeCreateSchema }, preHandler: write },
    async (req, reply) =>
      reply.code(201).send(await d.recipes.create(req.params.id, req.body, actorOf(req))),
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/recipes/:id',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => d.recipes.get(req.params.id),
  );
  app.put<{ Params: { id: string }; Body: { name: string; definition: RecipeDefinition } }>(
    '/api/v1/recipes/:id',
    { schema: { params: idParam, body: recipeUpdateSchema }, preHandler: write },
    async (req) => d.recipes.update(req.params.id, req.body, actorOf(req)),
  );
  app.delete<{ Params: { id: string } }>(
    '/api/v1/recipes/:id',
    { schema: { params: idParam }, preHandler: sensitive },
    async (req, reply) => {
      await d.recipes.remove(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { id: string } }>(
    '/api/v1/recipes/:id/run',
    { schema: { params: idParam }, preHandler: sensitive },
    async (req, reply) => {
      const a = actorOf(req);
      return reply.code(202).send(
        await d.recipes.launch(req.params.id, 'manual', {
          actor: a.ownerId,
          correlationId: a.correlationId,
        }),
      );
    },
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/recipes/:id/jobs',
    { schema: { params: idParam }, preHandler: asFull },
    async (req, reply) => {
      noStore(reply);
      return { jobs: await d.recipes.jobsOf(req.params.id) };
    },
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/jobs/:id',
    { schema: { params: idParam }, preHandler: asFull },
    async (req, reply) => {
      noStore(reply);
      return d.recipes.job(req.params.id);
    },
  );
  app.post<{ Params: { id: string } }>(
    '/api/v1/jobs/:id/cancel',
    { schema: { params: idParam }, preHandler: write },
    async (req) => d.recipes.cancel(req.params.id, actorOf(req)),
  );

  // ===== Archives =====
  app.get<{ Params: { id: string } }>(
    '/api/v1/folders/:id/archives',
    { schema: { params: idParam }, preHandler: asFull },
    async (req, reply) => {
      noStore(reply);
      return { archives: await d.archives.forFolder(req.params.id) };
    },
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/archives/:id',
    { schema: { params: idParam }, preHandler: asFull },
    async (req, reply) => {
      noStore(reply);
      return d.archives.get(req.params.id);
    },
  );
  app.patch<{ Params: { id: string }; Body: { protected: boolean } }>(
    '/api/v1/archives/:id',
    { schema: { params: idParam, body: archiveProtectSchema }, preHandler: write },
    async (req) => d.archives.setProtected(req.params.id, req.body.protected, actorOf(req)),
  );
  app.post<{ Params: { id: string } }>(
    '/api/v1/archives/:id/verify',
    { schema: { params: idParam }, preHandler: write },
    async (req) => d.archives.verify(req.params.id, actorOf(req)),
  );
  app.delete<{ Params: { id: string } }>(
    '/api/v1/archives/:id',
    { schema: { params: idParam }, preHandler: sensitive },
    async (req, reply) => {
      await d.archives.remove(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { id: string } }>(
    '/api/v1/archives/:id/key',
    { schema: { params: idParam }, preHandler: sensitive },
    async (req, reply) => {
      noStore(reply);
      return { key: await d.archives.key(req.params.id, actorOf(req)) };
    },
  );
  app.get<{ Params: { id: string }; Querystring: { copy?: string } }>(
    '/api/v1/archives/:id/download',
    { schema: { params: idParam, querystring: downloadQuery }, preHandler: [asFull, recent] },
    async (req, reply) => {
      const range = req.headers.range;
      const f = await d.archives.open(
        req.params.id,
        {
          ...(req.query.copy ? { copyId: req.query.copy } : {}),
          ...(typeof range === 'string' ? { range } : {}),
          signal: abortOnClose(reply),
        },
        actorOf(req),
      );
      return sendArchive(reply, f);
    },
  );

  // ===== Partages (administrateur) =====
  app.get<{ Params: { id: string } }>(
    '/api/v1/archives/:id/shares',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => ({ shares: await d.shares.list(req.params.id) }),
  );
  app.post<{ Params: { id: string }; Body: { ttlHours: number; maxDownloads: number } }>(
    '/api/v1/archives/:id/shares',
    { schema: { params: idParam, body: shareCreateSchema }, preHandler: sensitive },
    async (req, reply) => {
      noStore(reply);
      return reply.code(201).send(await d.shares.create(req.params.id, req.body, actorOf(req)));
    },
  );
  app.delete<{ Params: { id: string } }>(
    '/api/v1/shares/:id',
    { schema: { params: idParam }, preHandler: write },
    async (req, reply) => {
      await d.shares.revoke(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );

  // ===== Partage public : le jeton secret tient lieu d'accès (durée et quota bornés, débit limité) =====
  const publicLimit = { rateLimit: { max: d.publicRateLimit, timeWindow: '1 minute' } };
  app.get<{ Params: { token: string } }>(
    '/api/v1/share/:token',
    { schema: { params: tokenParam }, config: publicLimit },
    async (req, reply) => {
      noStore(reply);
      return d.shares.info(req.params.token);
    },
  );
  app.get<{ Params: { token: string } }>(
    '/api/v1/share/:token/download',
    { schema: { params: tokenParam }, config: publicLimit },
    async (req, reply) => {
      const range = req.headers.range;
      const f = await d.shares.download(
        req.params.token,
        typeof range === 'string' ? range : undefined,
        req.id,
        abortOnClose(reply),
      );
      return sendArchive(reply, f);
    },
  );
}
