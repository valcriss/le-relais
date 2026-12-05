import { randomInt, timingSafeEqual } from 'node:crypto';
import type { OtpAction, ReferentSessionInfo } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import {
  AppError,
  conflict,
  forbidden,
  tooManyAttempts,
  validation,
} from '../../../shared/errors.js';
import { type Keyring, randomToken, safeEqual } from '../../../shared/keyring.js';
import type { Courier } from '../../continuity/infrastructure/courier.js';
import type { AuditService } from '../../identity/application/audit.service.js';

export const REFERENT_ABSOLUTE_MS = 24 * 3_600_000;
export const REFERENT_IDLE_MS = 60 * 60_000;
const OTP_TTL_MS = 10 * 60_000;
const OTP_GRANT_MS = 10 * 60_000;
const OTP_MIN_INTERVAL_MS = 30_000;
const OTP_MAX_ATTEMPTS = 5;

export interface RefSession {
  id: string;
  trustedUserId: string;
  trustedEmailId: string;
  activationId: string;
  csrfHash: string;
  displayName: string;
  email: string;
}

export interface Issued {
  token: string;
  maxAgeMs: number;
  info: ReferentSessionInfo;
}

/** Sujet d'audit d'une personne de confiance (jamais un identifiant de propriétaire). */
export const auditActor = (s: { trustedUserId: string }) => `trusted:${s.trustedUserId}`;

/**
 * Accès des personnes de confiance : échange du lien contre une session, authentification de chaque requête,
 * code à usage unique pour les actions sensibles. Refus par défaut : hors plan actif, en maintenance ou en
 * verrouillage d'urgence, aucune session n'est valable.
 */
export class ReferentAccess {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly keyring: Keyring,
    private readonly courier: Courier,
    private readonly audit: AuditService,
    private readonly lockedDown: () => Promise<boolean>,
  ) {}

  /** Activation en cours si (et seulement si) le plan est actif, hors maintenance et hors verrouillage. */
  async currentActivation(): Promise<{ id: string; activatedAt: Date } | null> {
    if (await this.lockedDown()) return null;
    const s = await this.db.continuitySettings.findUnique({ where: { id: 1 } });
    if (!s || s.state !== 'CONTINUITY_ACTIVE' || s.maintenanceStartedAt) return null;
    return this.db.activation.findFirst({
      where: { endedAt: null },
      orderBy: { activatedAt: 'desc' },
      select: { id: true, activatedAt: true },
    });
  }

  private csrfFor(token: string): string {
    return this.keyring.hash('referent-csrf', token);
  }

  checkCsrf(token: string, header: string | undefined): boolean {
    return !!header && safeEqual(this.csrfFor(token), header);
  }

  /** Échange le lien personnel contre une session. Un lien inconnu ou révoqué reste indiscernable. */
  async exchange(
    token: string,
    ctx: { ip: string; userAgent: string | undefined; correlationId: string },
  ): Promise<Issued> {
    const link = await this.db.accessLink.findUnique({
      where: { tokenHash: this.keyring.hash('access-link', token) },
      include: { trustedEmail: { include: { trustedUser: true } } },
    });
    if (!link || link.revokedAt || !link.trustedEmail.verifiedAt)
      throw new AppError(401, 'invalid_link', 'Ce lien n’est pas valable.');
    const activation = await this.currentActivation();
    if (!activation)
      throw new AppError(403, 'access_unavailable', 'L’accès n’est pas ouvert pour le moment.');
    const now = this.clock.now();
    const sessionToken = randomToken(32);
    const user = link.trustedEmail.trustedUser;
    const row = await this.db.$transaction(async (tx) => {
      await tx.accessLink.update({ where: { id: link.id }, data: { lastUsedAt: now } });
      return tx.referentSession.create({
        data: {
          tokenHash: this.keyring.hash('referent-session', sessionToken),
          csrfHash: this.csrfFor(sessionToken),
          trustedUserId: user.id,
          trustedEmailId: link.trustedEmailId,
          activationId: activation.id,
          lastSeenAt: now,
          expiresAt: new Date(now.getTime() + REFERENT_ABSOLUTE_MS),
          userAgent: ctx.userAgent?.slice(0, 300),
          ip: ctx.ip,
        },
      });
    });
    await this.audit.record({
      actor: `trusted:${user.id}`,
      type: 'referent.session_opened',
      result: 'success',
      correlationId: ctx.correlationId,
      resource: row.id,
    });
    return {
      token: sessionToken,
      maxAgeMs: REFERENT_ABSOLUTE_MS,
      info: await this.info(sessionToken, row.id),
    };
  }

  private async info(token: string, id: string): Promise<ReferentSessionInfo> {
    const row = await this.db.referentSession.findUniqueOrThrow({
      where: { id },
      include: { trustedUser: true, trustedEmail: true },
    });
    const owner = await this.db.owner.findFirstOrThrow({ where: { setupComplete: true } });
    const activation = await this.db.activation.findUniqueOrThrow({
      where: { id: row.activationId },
    });
    return {
      displayName: row.trustedUser.displayName,
      firstName: row.trustedUser.firstName,
      welcomeMessage: row.trustedUser.welcomeMessage,
      email: maskEmail(row.trustedEmail.email),
      ownerFirstName: owner.firstName,
      activatedAt: activation.activatedAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      csrfToken: this.csrfFor(token),
    };
  }

  /** Session valable à l'instant T ; sinon null. Chaque requête revérifie le plan, le lien et la durée. */
  async authenticate(token: string): Promise<RefSession | null> {
    const row = await this.db.referentSession.findUnique({
      where: { tokenHash: this.keyring.hash('referent-session', token) },
      include: { trustedUser: true, trustedEmail: { include: { link: true } } },
    });
    if (!row || row.revokedAt) return null;
    const now = this.clock.now();
    if (row.expiresAt <= now || now.getTime() - row.lastSeenAt.getTime() >= REFERENT_IDLE_MS)
      return null;
    if (!row.trustedEmail.link || row.trustedEmail.link.revokedAt) return null;
    const activation = await this.currentActivation();
    if (!activation || activation.id !== row.activationId) return null;
    await this.db.referentSession.update({ where: { id: row.id }, data: { lastSeenAt: now } });
    return {
      id: row.id,
      trustedUserId: row.trustedUserId,
      trustedEmailId: row.trustedEmailId,
      activationId: row.activationId,
      csrfHash: row.csrfHash,
      displayName: row.trustedUser.displayName,
      email: row.trustedEmail.email,
    };
  }

  async describe(token: string, s: RefSession): Promise<ReferentSessionInfo> {
    return this.info(token, s.id);
  }

  async logout(s: RefSession, correlationId: string): Promise<void> {
    await this.db.referentSession.updateMany({
      where: { id: s.id },
      data: { revokedAt: this.clock.now() },
    });
    await this.audit.record({
      actor: auditActor(s),
      type: 'referent.session_closed',
      result: 'success',
      correlationId,
      resource: s.id,
    });
  }

  // --- Code à usage unique pour les actions sensibles ---
  private otpHash(sessionId: string, action: string, code: string): string {
    return this.keyring.hash('referent-otp', `${sessionId}:${action}:${code}`);
  }

  /** Envoie un code à l'adresse vérifiée de la session, lié à la session et à l'action. */
  async requestOtp(s: RefSession, action: OtpAction, correlationId: string): Promise<void> {
    if (!this.courier.enabled)
      throw conflict('mail_disabled', 'Aucun transport e-mail n’est configuré.');
    const now = this.clock.now();
    const row = await this.db.referentSession.findUniqueOrThrow({ where: { id: s.id } });
    if (
      row.otpExpires &&
      row.otpExpires.getTime() - OTP_TTL_MS + OTP_MIN_INTERVAL_MS > now.getTime()
    )
      throw tooManyAttempts();
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db.referentSession.update({
      where: { id: s.id },
      data: {
        otpHash: this.otpHash(s.id, action, code),
        otpAction: action,
        otpExpires: new Date(now.getTime() + OTP_TTL_MS),
        otpAttempts: 0,
        otpGrantAction: null,
        otpGrantUntil: null,
      },
    });
    try {
      await this.courier.deliver({
        to: s.email,
        subject: 'Votre code de confirmation',
        text: `Votre code de confirmation : ${code}\n\nIl est valable 10 minutes et ne sert qu’à l’action que vous venez de demander. Si ce n’est pas vous, ne le communiquez à personne.`,
        html: `<p>Votre code de confirmation : <strong>${code}</strong></p><p>Il est valable 10 minutes et ne sert qu’à l’action que vous venez de demander. Si ce n’est pas vous, ne le communiquez à personne.</p>`,
      });
    } catch {
      throw new AppError(502, 'mail_failed', 'L’envoi du code a échoué.');
    }
    await this.audit.record({
      actor: auditActor(s),
      type: 'referent.otp_requested',
      result: 'success',
      correlationId,
      resource: s.id,
      metadata: { action: action.length },
    });
  }

  async verifyOtp(s: RefSession, code: string, correlationId: string): Promise<void> {
    const row = await this.db.referentSession.findUniqueOrThrow({ where: { id: s.id } });
    const now = this.clock.now();
    if (
      !row.otpHash ||
      !row.otpAction ||
      !row.otpExpires ||
      row.otpExpires <= now ||
      row.otpAttempts >= OTP_MAX_ATTEMPTS
    )
      throw conflict('code_expired', 'Code expiré ou trop d’essais : demandez un nouveau code.');
    const given = Buffer.from(this.otpHash(s.id, row.otpAction, code));
    const expected = Buffer.from(row.otpHash);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      await this.db.referentSession.update({
        where: { id: s.id },
        data: { otpAttempts: { increment: 1 } },
      });
      await this.audit.record({
        actor: auditActor(s),
        type: 'referent.otp_failed',
        result: 'failure',
        correlationId,
        resource: s.id,
      });
      throw validation('Code invalide.');
    }
    await this.db.referentSession.update({
      where: { id: s.id },
      data: {
        otpHash: null,
        otpAction: null,
        otpExpires: null,
        otpAttempts: 0,
        otpGrantAction: row.otpAction,
        otpGrantUntil: new Date(now.getTime() + OTP_GRANT_MS),
      },
    });
  }

  /** Consomme l'autorisation obtenue par code : usage unique, liée à l'action (rejeu impossible). */
  async consumeGrant(s: RefSession, action: OtpAction): Promise<void> {
    const res = await this.db.referentSession.updateMany({
      where: { id: s.id, otpGrantAction: action, otpGrantUntil: { gt: this.clock.now() } },
      data: { otpGrantAction: null, otpGrantUntil: null },
    });
    if (res.count !== 1) throw forbidden('otp_required');
  }
}

export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}
