/** Contrats partagés entre frontend, backend et agent. Source de vérité des schémas d'API. */

export type HealthStatus = 'ok';

export interface HealthResponse {
  status: HealthStatus;
  service: string;
  version: string;
}

/** Schéma JSON de la réponse de santé (utilisé par Fastify pour valider la sérialisation). */
export const healthResponseSchema = {
  type: 'object',
  required: ['status', 'service', 'version'],
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['ok'] },
    service: { type: 'string' },
    version: { type: 'string' },
  },
} as const;
