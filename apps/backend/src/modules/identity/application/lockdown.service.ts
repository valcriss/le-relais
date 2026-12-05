import type { LockdownStatus } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import type { AuditService } from './audit.service.js';
import type { RequestContext } from './auth.service.js';
import type { ActiveSession, SessionService } from './session.service.js';

/**
 * Verrouillage d'urgence (docs/17-security.md). Effets implémentés au lot 2 : toutes les autres
 * sessions sont révoquées, la session courante est conservée, l'état du plan n'est pas modifié.
 * Les modules à venir (liens référents, téléchargements, recettes, partages) DOIVENT consulter
 * isActive() avant d'agir : refus par défaut tant que le verrouillage est actif.
 */
export class LockdownService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async status(): Promise<LockdownStatus> {
    const owner = await this.db.owner.findFirst({ where: { setupComplete: true } });
    return {
      active: !!owner?.lockdownAt,
      since: owner?.lockdownAt?.toISOString() ?? null,
    };
  }

  async isActive(): Promise<boolean> {
    return (await this.status()).active;
  }

  async activate(session: ActiveSession, ctx: RequestContext): Promise<LockdownStatus> {
    await this.db.owner.update({
      where: { id: session.ownerId },
      data: { lockdownAt: this.clock.now() },
    });
    const revoked = await this.sessions.revokeAllExcept(session.ownerId, session.id);
    await this.audit.record({
      actor: session.ownerId,
      type: 'security.lockdown.activate',
      result: 'success',
      correlationId: ctx.correlationId,
      metadata: { revokedSessions: revoked },
    });
    return this.status();
  }

  async lift(ownerId: string, ctx: RequestContext): Promise<LockdownStatus> {
    await this.db.owner.update({ where: { id: ownerId }, data: { lockdownAt: null } });
    await this.audit.record({
      actor: ownerId,
      type: 'security.lockdown.lift',
      result: 'success',
      correlationId: ctx.correlationId,
    });
    return this.status();
  }
}
