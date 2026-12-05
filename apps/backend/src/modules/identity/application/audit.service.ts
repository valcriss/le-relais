import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';

export interface AuditInput {
  actor: string;
  type: string;
  result: 'success' | 'failure';
  correlationId: string;
  resource?: string;
  /** Jamais de secret, jeton, code ou mot de passe dans les métadonnées. */
  metadata?: Record<string, string | number | boolean | null>;
}

/** Journal d'audit en ajout seul (protégé aussi par un déclencheur SQL). */
export class AuditService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async record(e: AuditInput): Promise<void> {
    await this.db.auditEvent.create({
      data: {
        at: this.clock.now(),
        actor: e.actor,
        type: e.type,
        result: e.result,
        correlationId: e.correlationId,
        resource: e.resource ?? null,
        metadata: e.metadata ?? undefined,
      },
    });
  }
}
