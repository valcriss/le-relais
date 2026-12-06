import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import rateLimit from '@fastify/rate-limit';
import {
  AGENT_PROTO,
  enrollBodySchema,
  heartbeatBodySchema,
  renewBodySchema,
} from '@relais/contracts';
import Fastify, { type FastifyRequest } from 'fastify';
import { AppError, conflict, unauthorized } from '../../../shared/errors.js';
import type { AgentService, AuthedAgent, Heartbeat } from '../application/agent.service.js';
import type { TlsMaterial } from '../application/authority.service.js';
import type { AgentBroker, Job } from '../application/broker.js';

declare module 'fastify' {
  interface FastifyRequest {
    agent?: AuthedAgent;
  }
}

export interface AgentServerDeps {
  agents: AgentService;
  broker: AgentBroker;
  tls: TlsMaterial;
  logLevel: string;
  /** Requêtes d'enrôlement par minute et par adresse (jeton à usage unique, mais on limite le bruit). */
  enrollRateLimit: number;
  /** Mode sécurisé après restauration : aucun ordre ni battement n'est accepté (réponse 503). */
  blocked: () => Promise<boolean>;
}

/** Attente maximale d'un long-polling (le client reboucle aussitôt). */
export const MAX_POLL_SECONDS = 30;
const MAX_META_BYTES = 12 * 1024;
const JSON_LIMIT = 64 * 1024;
const CODE = /^[a-z_]{1,40}$/;

export interface PollQuery {
  wait?: string;
}

/**
 * Écoute dédiée aux agents : TLS 1.3 avec certificat client OBLIGATOIRE (sauf pour l'enrôlement, protégé par un
 * jeton à usage unique). Aucune route de l'interface d'administration n'est exposée ici, et réciproquement.
 */
export async function buildAgentServer(d: AgentServerDeps) {
  const app = Fastify({
    logger: {
      level: d.logLevel,
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    genReqId: () => randomUUID(),
    https: {
      key: d.tls.serverKeyPem,
      // Chaîne complète (certificat serveur puis autorité) : l'agent épingle l'autorité à l'enrôlement.
      cert: `${d.tls.serverCertPem.trim()}
${d.tls.caCertPem.trim()}
`,
      ca: d.tls.caCertPem,
      requestCert: true,
      // L'enrôlement n'a pas encore de certificat : chaque route protégée vérifie `socket.authorized`.
      rejectUnauthorized: false,
      minVersion: 'TLSv1.3',
    },
    // Les résultats sont des flux de fichiers : aucun délai global de réception, bornes par route pour le JSON.
    requestTimeout: 0,
    bodyLimit: Number.MAX_SAFE_INTEGER,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } },
  });
  app.removeContentTypeParser(['text/plain']);
  // Corps des résultats : transmis tel quel (flux) à l'appelant côté console, jamais mis en mémoire.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) =>
    done(null, payload),
  );

  app.setErrorHandler((err, req, reply) => {
    const correlationId = req.id;
    if (err instanceof AppError) {
      return reply.code(err.status).send({ code: err.code, message: err.message, correlationId });
    }
    const e = err as { validation?: unknown; statusCode?: number };
    if (e.validation) {
      return reply
        .code(422)
        .send({ code: 'validation_error', message: 'Requête invalide.', correlationId });
    }
    if (e.statusCode === 429) {
      return reply
        .code(429)
        .send({ code: 'too_many_attempts', message: 'Trop de requêtes.', correlationId });
    }
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply
        .code(e.statusCode)
        .send({ code: 'bad_request', message: 'Requête invalide.', correlationId });
    }
    req.log.error({ err }, 'erreur interne');
    return reply
      .code(500)
      .send({ code: 'internal_error', message: 'Erreur interne.', correlationId });
  });
  app.setNotFoundHandler((req, reply) =>
    reply
      .code(404)
      .send({ code: 'not_found', message: 'Ressource introuvable.', correlationId: req.id }),
  );

  await app.register(rateLimit, { global: true, max: 6000, timeWindow: '1 minute' });

  /** Identité = certificat client valide pour NOTRE autorité, empreinte connue, non révoqué, non expiré. */
  const asAgent = async (req: FastifyRequest): Promise<void> => {
    const socket = req.raw.socket as TLSSocket;
    if (!socket.authorized) throw unauthorized();
    // Certificat validé par TLS contre NOTRE autorité (`authorized`) : son empreinte identifie l'agent.
    req.agent = await d.agents.authenticate(socket.getPeerCertificate(false).raw);
    if (await d.blocked()) {
      throw new AppError(503, 'safe_mode', 'Console en mode sécurisé : reprise après validation.');
    }
  };
  // Posé par `asAgent` (onRequest) : toute route protégée le déclare, sinon elle refuse par défaut (401).
  const agentOf = (req: FastifyRequest): AuthedAgent => req.agent!;
  const compatible = (a: AuthedAgent) => {
    if (a.proto !== AGENT_PROTO) {
      throw conflict('agent_incompatible', 'Version de protocole non prise en charge.');
    }
  };

  app.post<{ Body: { token: string; csr: string; version: string; proto: number } }>(
    '/agent/v1/enroll',
    {
      schema: { body: enrollBodySchema },
      bodyLimit: JSON_LIMIT,
      config: { rateLimit: { max: d.enrollRateLimit, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const { token, csr, version, proto } = req.body;
      const out = await d.agents.enroll(token, csr, { version, proto }, req.id);
      return reply
        .header('cache-control', 'no-store')
        .code(201)
        .send({ agentId: out.agentId, certificate: out.certPem, expiresAt: out.notAfter });
    },
  );

  app.post<{ Body: Heartbeat }>(
    '/agent/v1/heartbeat',
    { schema: { body: heartbeatBodySchema }, bodyLimit: JSON_LIMIT, onRequest: asAgent },
    async (req) => d.agents.heartbeat(agentOf(req), req.body),
  );

  app.post<{ Body: { csr: string } }>(
    '/agent/v1/renew',
    { schema: { body: renewBodySchema }, bodyLimit: JSON_LIMIT, onRequest: asAgent },
    async (req, reply) => {
      const out = await d.agents.renew(agentOf(req), req.body.csr, req.id);
      return reply
        .header('cache-control', 'no-store')
        .send({ certificate: out.certPem, expiresAt: out.notAfter });
    },
  );

  app.get<{ Querystring: PollQuery }>(
    '/agent/v1/poll',
    {
      onRequest: asAgent,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { wait: { type: 'string', pattern: '^(?:[0-9]|[12][0-9]|30)$' } },
        },
      },
    },
    async (req, reply) => {
      const agent = agentOf(req);
      compatible(agent);
      const ac = new AbortController();
      reply.raw.once('close', () => ac.abort());
      const jobs: Job[] = await d.broker.poll(
        agent.id,
        (req.query.wait === undefined ? MAX_POLL_SECONDS : Number(req.query.wait)) * 1000,
        ac.signal,
      );
      return reply.header('cache-control', 'no-store').send({ jobs });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/agent/v1/jobs/:id/result',
    {
      onRequest: asAgent,
      schema: {
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
        },
      },
    },
    async (req, reply) => {
      const agent = agentOf(req);
      compatible(agent);
      const body: Readable = req.body instanceof Readable ? req.body : Readable.from([]);
      const status = req.headers['x-relais-status'];
      const metaHeader = req.headers['x-relais-meta'];
      const reject = (code: number, error: string) => {
        body.resume();
        return reply
          .code(code)
          .send({ code: error, message: 'Résultat refusé.', correlationId: req.id });
      };
      if (typeof status !== 'string') return reject(422, 'validation_error');
      let outcome: Parameters<AgentBroker['complete']>[2];
      if (status === 'ok') {
        let meta: Record<string, unknown> = {};
        if (typeof metaHeader === 'string') {
          if (metaHeader.length > MAX_META_BYTES) return reject(422, 'validation_error');
          try {
            const parsed: unknown = JSON.parse(Buffer.from(metaHeader, 'base64').toString('utf8'));
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
              return reject(422, 'validation_error');
            }
            meta = parsed as Record<string, unknown>;
          } catch {
            return reject(422, 'validation_error');
          }
        }
        outcome = { ok: true, meta, body };
      } else if (CODE.test(status)) {
        outcome = { ok: false, code: status };
      } else {
        return reject(422, 'validation_error');
      }
      // Ordre inconnu, déjà traité, expiré ou destiné à un autre agent : refusé, le corps est jeté.
      if (!d.broker.complete(agent.id, req.params.id, outcome)) return reject(404, 'not_found');
      if (outcome.ok) {
        // Le corps est consommé par l'appelant (navigateur) : la réponse à l'agent attend la fin du flux.
        await new Promise<void>((resolve) => {
          body.once('end', resolve);
          body.once('close', resolve);
        });
      }
      return reply.code(204).send();
    },
  );

  return app;
}

export type AgentServer = Awaited<ReturnType<typeof buildAgentServer>>;
