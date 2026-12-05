import type { LoginEventSummary } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import type { Mailer } from '../infrastructure/mailer.js';
import type { AuditService } from './audit.service.js';
import type { RequestContext } from './auth.service.js';

const METHOD_LABEL: Record<string, string> = {
  totp: 'mot de passe et code TOTP',
  passkey: 'mot de passe et Passkey',
  recovery: 'mot de passe et code de secours',
  setup: "assistant d'installation",
};

/** Historique des connexions et notification de chaque nouvelle connexion administrateur. */
export class LoginHistoryService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly mailer: Mailer,
    private readonly audit: AuditService,
  ) {}

  async record(
    ownerId: string,
    result: 'success' | 'failure',
    method: string,
    ctx: RequestContext,
  ): Promise<void> {
    await this.db.loginEvent.create({
      data: {
        ownerId,
        at: this.clock.now(),
        result,
        method,
        ip: ctx.ip?.slice(0, 64) ?? null,
        userAgent: ctx.userAgent?.slice(0, 200) ?? null,
      },
    });
  }

  async list(ownerId: string, limit = 50): Promise<LoginEventSummary[]> {
    const rows = await this.db.loginEvent.findMany({
      where: { ownerId },
      orderBy: { at: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      at: r.at.toISOString(),
      result: r.result === 'success' ? 'success' : 'failure',
      method: r.method,
      ip: r.ip,
      userAgent: r.userAgent,
    }));
  }

  /** Meilleur effort : une panne SMTP ne bloque jamais la connexion, mais elle est auditée. Aucun secret dans le message. */
  async notifyNewLogin(ownerId: string, method: string, ctx: RequestContext): Promise<void> {
    if (!this.mailer.enabled) {
      await this.audit.record({
        actor: ownerId,
        type: 'notification.login',
        result: 'failure',
        correlationId: ctx.correlationId,
        metadata: { reason: 'no_transport' },
      });
      return;
    }
    const owner = await this.db.owner.findUniqueOrThrow({ where: { id: ownerId } });
    const when = this.clock.now().toISOString();
    try {
      await this.mailer.send({
        to: owner.email,
        subject: 'Le Relais — nouvelle connexion à votre compte',
        text: [
          `Bonjour ${owner.firstName},`,
          '',
          'Une nouvelle session administrateur vient de s’ouvrir sur Le Relais.',
          `Date (UTC) : ${when}`,
          `Méthode : ${METHOD_LABEL[method] ?? method}`,
          `Adresse IP : ${ctx.ip ?? 'inconnue'}`,
          `Navigateur : ${ctx.userAgent ?? 'inconnu'}`,
          '',
          'Si ce n’est pas vous, ouvrez le centre de sécurité : révoquez les sessions,',
          'activez le verrouillage d’urgence et changez vos facteurs de connexion.',
        ].join('\n'),
      });
      await this.audit.record({
        actor: ownerId,
        type: 'notification.login',
        result: 'success',
        correlationId: ctx.correlationId,
      });
    } catch {
      await this.audit.record({
        actor: ownerId,
        type: 'notification.login',
        result: 'failure',
        correlationId: ctx.correlationId,
        metadata: { reason: 'send_failed' },
      });
    }
  }
}
