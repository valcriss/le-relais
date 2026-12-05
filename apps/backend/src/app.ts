import Fastify, { type FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import type { Config } from './config.js';
import { registerHealthRoutes } from './modules/health/presentation/routes.js';

/** Construit l'application Fastify (sans écouter) pour permettre les tests par injection. */
export async function buildApp(config: Config): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      // Aucun secret, cookie ni jeton dans les journaux.
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    },
  });
  await app.register(helmet);
  registerHealthRoutes(app, config);
  return app;
}
