import type { FastifyInstance } from 'fastify';
import { healthResponseSchema, type HealthResponse } from '@relais/contracts';
import type { Config } from '../../../config.js';

export function registerHealthRoutes(app: FastifyInstance, config: Config): void {
  app.get('/health', { schema: { response: { 200: healthResponseSchema } } }, async () => {
    const body: HealthResponse = {
      status: 'ok',
      service: 'relais-backend',
      version: config.version,
    };
    return body;
  });
}
