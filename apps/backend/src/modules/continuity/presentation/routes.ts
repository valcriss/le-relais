import {
  type ContinuitySettingsRequest,
  type TemplateBody,
  type TestResult,
  type TokenRequest,
  continuitySettingsSchema,
  notificationTestSchema,
  simulationAdvanceSchema,
  simulationCreateSchema,
  templateBodySchema,
  templatePreviewSchema,
  testAddressCreateSchema,
  testResultSchema,
  tokenSchema,
  codeSchema,
} from '@relais/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  type GuardDeps,
  authOf,
  originGuard,
  requireRecentAuth,
  requireSession,
} from '../../identity/presentation/guards.js';
import type { Actor, ContinuityService } from '../application/continuity.service.js';
import type { NotificationService } from '../application/notification.service.js';
import type { SimulationService } from '../application/simulation.service.js';
import type { TemplateService } from '../application/templates.service.js';
import type { NotificationKey } from '../domain/templates.js';

export interface ContinuityDeps extends GuardDeps {
  continuity: ContinuityService;
  notifications: NotificationService;
  templates: TemplateService;
  simulations: SimulationService;
  /** Limite par minute des routes publiques (jetons). */
  publicRateLimit: number;
}

const idParam = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;
const keyParam = {
  type: 'object',
  required: ['key'],
  properties: { key: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;

const actorOf = (req: FastifyRequest): Actor => ({
  ownerId: authOf(req).ownerId,
  correlationId: req.id,
});

/**
 * Routes du lot 4. Administration : session complète (refus par défaut), CSRF pour les mutations,
 * réauthentification récente pour tout ce qui change le plan. Routes publiques : uniquement la confirmation
 * par jeton (POST), limitée en débit, avec une réponse identique pour tout jeton refusé.
 */
export function registerContinuityRoutes(app: FastifyInstance, d: ContinuityDeps): void {
  const origin = originGuard(d);
  const asFull = requireSession(d, ['full']);
  const recent = requireRecentAuth(d);
  const write = [origin, asFull];
  const sensitive = [origin, asFull, recent];
  const publicLimit = { config: { rateLimit: { max: d.publicRateLimit, timeWindow: '1 minute' } } };

  // --- Confirmation publique par jeton (les jetons de simulation sont refusés ici : SIM-010) ---
  app.post<{ Body: TokenRequest }>(
    '/api/v1/confirmation',
    { schema: { body: tokenSchema }, preHandler: origin, ...publicLimit },
    async (req) => {
      await d.continuity.confirmWithToken(req.body.token, req.id);
      return { confirmed: true };
    },
  );
  app.post<{ Body: TokenRequest }>(
    '/api/v1/simulation-confirmation',
    { schema: { body: tokenSchema }, preHandler: origin, ...publicLimit },
    async (req) => {
      await d.simulations.confirmWithToken(req.body.token);
      return { confirmed: true };
    },
  );

  // --- Plan réel ---
  app.get('/api/v1/continuity', { preHandler: asFull }, async () => d.continuity.status());
  app.put<{ Body: ContinuitySettingsRequest }>(
    '/api/v1/continuity/settings',
    { schema: { body: continuitySettingsSchema }, preHandler: sensitive },
    async (req) => d.continuity.updateSettings(req.body, actorOf(req)),
  );
  app.post('/api/v1/continuity/arm', { preHandler: sensitive }, async (req) =>
    d.continuity.arm(actorOf(req)),
  );
  app.post('/api/v1/continuity/disarm', { preHandler: sensitive }, async (req) =>
    d.continuity.disarm(actorOf(req)),
  );
  app.post('/api/v1/continuity/confirm', { preHandler: write }, async (req) =>
    d.continuity.confirmManually(actorOf(req)),
  );
  app.post('/api/v1/continuity/takeover', { preHandler: sensitive }, async (req) =>
    d.continuity.takeover(actorOf(req)),
  );
  app.post('/api/v1/continuity/maintenance/start', { preHandler: sensitive }, async (req) =>
    d.continuity.startMaintenance(actorOf(req)),
  );
  app.post('/api/v1/continuity/maintenance/end', { preHandler: sensitive }, async (req) =>
    d.continuity.endMaintenance(actorOf(req)),
  );
  app.post('/api/v1/continuity/scheduler/unblock', { preHandler: sensitive }, async (req) =>
    d.continuity.setSchedulerBlocked(false, actorOf(req)),
  );

  // --- Modèles ---
  app.get('/api/v1/notifications/templates', { preHandler: asFull }, async () => ({
    templates: await d.templates.list(),
  }));
  app.put<{ Params: { key: string }; Body: TemplateBody }>(
    '/api/v1/notifications/templates/:key',
    { schema: { params: keyParam, body: templateBodySchema }, preHandler: sensitive },
    async (req) => d.templates.put(req.params.key, req.body),
  );
  app.delete<{ Params: { key: string } }>(
    '/api/v1/notifications/templates/:key',
    { schema: { params: keyParam }, preHandler: sensitive },
    async (req) => d.templates.reset(req.params.key),
  );
  app.post<{ Params: { key: string }; Body: Partial<TemplateBody> }>(
    '/api/v1/notifications/templates/:key/preview',
    { schema: { params: keyParam, body: templatePreviewSchema }, preHandler: write },
    async (req) => d.templates.preview(req.params.key, req.body),
  );

  // --- Adresses de test, tests, historique, diagnostic ---
  app.get('/api/v1/notifications/test-addresses', { preHandler: asFull }, async () => ({
    addresses: await d.notifications.listTestAddresses(),
  }));
  app.post<{ Body: { email: string } }>(
    '/api/v1/notifications/test-addresses',
    { schema: { body: testAddressCreateSchema }, preHandler: write },
    async (req, reply) =>
      reply.code(201).send(await d.notifications.addTestAddress(req.body.email, actorOf(req))),
  );
  app.post<{ Params: { id: string }; Body: { code: string } }>(
    '/api/v1/notifications/test-addresses/:id/verify',
    { schema: { params: idParam, body: codeSchema }, preHandler: write },
    async (req) => d.notifications.verifyTestAddress(req.params.id, req.body.code, actorOf(req)),
  );
  app.delete<{ Params: { id: string } }>(
    '/api/v1/notifications/test-addresses/:id',
    { schema: { params: idParam }, preHandler: write },
    async (req, reply) => {
      await d.notifications.removeTestAddress(req.params.id);
      return reply.code(204).send();
    },
  );
  app.post<{ Body: { template: string } }>(
    '/api/v1/notifications/tests',
    { schema: { body: notificationTestSchema }, preHandler: write },
    async (req, reply) =>
      reply
        .code(202)
        .send(
          await d.notifications.runTests(
            req.body.template as NotificationKey | 'all',
            actorOf(req),
          ),
        ),
  );
  app.post<{ Params: { id: string }; Body: { result: TestResult } }>(
    '/api/v1/notifications/deliveries/:id/result',
    { schema: { params: idParam, body: testResultSchema }, preHandler: write },
    async (req, reply) => {
      await d.notifications.recordTestResult(req.params.id, req.body.result);
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { id: string } }>(
    '/api/v1/notifications/deliveries/:id/retry',
    { schema: { params: idParam }, preHandler: write },
    async (req, reply) => {
      await d.notifications.retry(req.params.id);
      return reply.code(204).send();
    },
  );
  app.get<{ Querystring: { scope?: 'real' | 'test'; limit?: string } }>(
    '/api/v1/notifications/deliveries',
    {
      preHandler: asFull,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            scope: { type: 'string', enum: ['real', 'test'] },
            limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' },
          },
        },
      },
    },
    async (req) => ({
      deliveries: await d.notifications.history(
        req.query.scope ?? 'real',
        Number(req.query.limit ?? '50'),
      ),
    }),
  );
  app.get('/api/v1/notifications/diagnostics', { preHandler: asFull }, async () =>
    d.notifications.diagnostics(),
  );

  // --- Simulations ---
  app.get('/api/v1/simulations', { preHandler: asFull }, async () => ({
    simulations: await d.simulations.list(),
  }));
  app.post<{ Body: { nDays: number; xDays: number } }>(
    '/api/v1/simulations',
    { schema: { body: simulationCreateSchema }, preHandler: write },
    async (req, reply) => reply.code(201).send(await d.simulations.create(req.body, actorOf(req))),
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/simulations/:id',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => d.simulations.get(req.params.id),
  );
  app.post<{ Params: { id: string }; Body: { days?: number; toNextDeadline?: boolean } }>(
    '/api/v1/simulations/:id/advance',
    { schema: { params: idParam, body: simulationAdvanceSchema }, preHandler: write },
    async (req) => d.simulations.advance(req.params.id, req.body, actorOf(req)),
  );
  app.post<{ Params: { id: string } }>(
    '/api/v1/simulations/:id/confirm',
    { schema: { params: idParam }, preHandler: write },
    async (req) => d.simulations.confirmManually(req.params.id, actorOf(req)),
  );
  app.post<{ Params: { id: string } }>(
    '/api/v1/simulations/:id/cancel',
    { schema: { params: idParam }, preHandler: write },
    async (req) => d.simulations.cancel(req.params.id, actorOf(req)),
  );
}
