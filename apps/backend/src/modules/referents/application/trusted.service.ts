import { randomInt, timingSafeEqual } from 'node:crypto';
import type { TrustedEmailView, TrustedProfileRequest, TrustedUserDetail } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { AppError, conflict, notFound, validation } from '../../../shared/errors.js';
import { type Keyring, randomToken } from '../../../shared/keyring.js';
import type { Courier } from '../../continuity/infrastructure/courier.js';
import { normalizeEmail } from '../../continuity/domain/recipients.js';
import type { AuditService } from '../../identity/application/audit.service.js';

export interface Actor {
  ownerId: string;
  correlationId: string;
}

const CODE_TTL_MS = 15 * 60_000;
const MAX_CODE_ATTEMPTS = 5;
const MAX_EMAILS = 5;

/** Contexte de scellement du jeton : lié à l'adresse, un jeton copié ailleurs ne s'ouvre pas. */
export const linkContext = (trustedEmailId: string) => `access-link:${trustedEmailId}`;

/** Personnes de confiance : profil, adresses vérifiées individuellement, lien d'accès par adresse. */
export class TrustedService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly keyring: Keyring,
    private readonly courier: Courier,
    private readonly audit: AuditService,
  ) {}

  private record(a: Actor, type: string, resource: string, metadata?: Record<string, number>) {
    return this.audit.record({
      actor: a.ownerId,
      type,
      result: 'success',
      correlationId: a.correlationId,
      resource,
      ...(metadata ? { metadata } : {}),
    });
  }

  private codeHash(id: string, code: string): string {
    return this.keyring.hash('trusted-email-code', `${id}:${code}`);
  }

  async detail(id: string): Promise<TrustedUserDetail> {
    const u = await this.db.trustedUser.findUnique({
      where: { id },
      include: { emails: { include: { link: true }, orderBy: { createdAt: 'asc' } } },
    });
    if (!u) throw notFound();
    const now = this.clock.now();
    const activeSessions = await this.db.referentSession.count({
      where: { trustedUserId: id, revokedAt: null, expiresAt: { gt: now } },
    });
    const emails: TrustedEmailView[] = u.emails.map((e) => ({
      id: e.id,
      email: e.email,
      verified: e.verifiedAt !== null,
      link: !e.link ? 'none' : e.link.revokedAt ? 'revoked' : 'active',
      lastUsedAt: e.link?.lastUsedAt?.toISOString() ?? null,
    }));
    return {
      id: u.id,
      displayName: u.displayName,
      firstName: u.firstName,
      label: u.label,
      phone: u.phone,
      welcomeMessage: u.welcomeMessage,
      shareContact: u.shareContact,
      emails,
      activeSessions,
    };
  }

  async updateProfile(
    id: string,
    input: TrustedProfileRequest,
    a: Actor,
  ): Promise<TrustedUserDetail> {
    const res = await this.db.trustedUser.updateMany({
      where: { id },
      data: {
        ...(input.displayName !== undefined ? { displayName: input.displayName.trim() } : {}),
        ...(input.firstName !== undefined ? { firstName: input.firstName.trim() } : {}),
        ...(input.label !== undefined ? { label: input.label?.trim() || null } : {}),
        ...(input.phone !== undefined ? { phone: input.phone?.trim() || null } : {}),
        ...(input.welcomeMessage !== undefined
          ? { welcomeMessage: input.welcomeMessage?.trim() || null }
          : {}),
        ...(input.shareContact !== undefined ? { shareContact: input.shareContact } : {}),
      },
    });
    if (res.count !== 1) throw notFound();
    await this.record(a, 'trusted.profile_updated', id);
    return this.detail(id);
  }

  /** Ajoute une adresse (jamais celle du propriétaire ni une adresse de test) et envoie un code de vérification. */
  async addEmail(userId: string, raw: string, a: Actor): Promise<TrustedEmailView> {
    if (!(await this.db.trustedUser.findUnique({ where: { id: userId } }))) throw notFound();
    if (!this.courier.enabled)
      throw conflict('mail_disabled', 'Aucun transport e-mail n’est configuré.');
    const email = normalizeEmail(raw);
    if (await this.db.trustedEmail.findUnique({ where: { email } }))
      throw conflict('email_in_use', 'Cette adresse est déjà enregistrée.');
    const [owner, test] = await Promise.all([
      this.db.owner.findFirst({ where: { email } }),
      this.db.testAddress.findUnique({ where: { email } }),
    ]);
    if (owner || test)
      throw conflict(
        'email_reserved',
        'Cette adresse est réservée (propriétaire ou adresse de test).',
      );
    if ((await this.db.trustedEmail.count({ where: { trustedUserId: userId } })) >= MAX_EMAILS)
      throw conflict('too_many_emails', 'Trop d’adresses pour cette personne.');
    const row = await this.db.trustedEmail.create({ data: { trustedUserId: userId, email } });
    await this.sendCode(row.id, email);
    await this.record(a, 'trusted.email_added', row.id);
    return { id: row.id, email, verified: false, link: 'none', lastUsedAt: null };
  }

  private async sendCode(id: string, email: string): Promise<void> {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db.trustedEmail.update({
      where: { id },
      data: {
        codeHash: this.codeHash(id, code),
        codeExpires: new Date(this.clock.now().getTime() + CODE_TTL_MS),
        attempts: 0,
      },
    });
    try {
      await this.courier.deliver({
        to: email,
        subject: 'Code de vérification de votre adresse',
        text: `Votre code de vérification : ${code}\n\nIl est valable 15 minutes. Communiquez-le uniquement à la personne qui vous l’a demandé.`,
        html: `<p>Votre code de vérification : <strong>${code}</strong></p><p>Il est valable 15 minutes. Communiquez-le uniquement à la personne qui vous l’a demandé.</p>`,
      });
    } catch {
      throw new AppError(502, 'mail_failed', 'L’envoi du code de vérification a échoué.');
    }
  }

  async resendCode(userId: string, emailId: string, a: Actor): Promise<void> {
    const row = await this.owned(userId, emailId);
    if (row.verifiedAt) throw conflict('already_verified', 'Cette adresse est déjà vérifiée.');
    await this.sendCode(row.id, row.email);
    await this.record(a, 'trusted.email_code_resent', emailId);
  }

  private async owned(userId: string, emailId: string) {
    const row = await this.db.trustedEmail.findFirst({
      where: { id: emailId, trustedUserId: userId },
    });
    if (!row) throw notFound();
    return row;
  }

  /** Vérification réussie : l'adresse devient notifiable et son lien d'accès permanent est créé. */
  async verifyEmail(
    userId: string,
    emailId: string,
    code: string,
    a: Actor,
  ): Promise<TrustedEmailView> {
    const row = await this.owned(userId, emailId);
    if (row.verifiedAt) throw conflict('already_verified', 'Cette adresse est déjà vérifiée.');
    const now = this.clock.now();
    if (
      !row.codeHash ||
      !row.codeExpires ||
      row.codeExpires < now ||
      row.attempts >= MAX_CODE_ATTEMPTS
    )
      throw conflict('code_expired', 'Code expiré ou trop d’essais : demandez un nouveau code.');
    const given = Buffer.from(this.codeHash(emailId, code));
    const expected = Buffer.from(row.codeHash);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      await this.db.trustedEmail.update({
        where: { id: emailId },
        data: { attempts: { increment: 1 } },
      });
      throw validation('Code invalide.');
    }
    await this.db.$transaction([
      this.db.trustedEmail.update({
        where: { id: emailId },
        data: { verifiedAt: now, codeHash: null, codeExpires: null, attempts: 0 },
      }),
      this.db.accessLink.create({ data: this.newLink(emailId) }),
    ]);
    await this.record(a, 'trusted.email_verified', emailId);
    return { id: emailId, email: row.email, verified: true, link: 'active', lastUsedAt: null };
  }

  private newLink(emailId: string) {
    const token = randomToken(32);
    return {
      trustedEmailId: emailId,
      tokenHash: this.keyring.hash('access-link', token),
      sealed: this.keyring.seal(token, linkContext(emailId)),
    };
  }

  async removeEmail(userId: string, emailId: string, a: Actor): Promise<void> {
    await this.owned(userId, emailId);
    await this.db.trustedEmail.delete({ where: { id: emailId } });
    await this.record(a, 'trusted.email_removed', emailId);
  }

  /** Nouveau lien (l'ancien cesse de fonctionner) : sessions de l'adresse fermées. Le lien n'est jamais montré. */
  async regenerateLink(userId: string, emailId: string, a: Actor): Promise<TrustedEmailView> {
    const row = await this.owned(userId, emailId);
    if (!row.verifiedAt) throw conflict('not_verified', 'Vérifiez d’abord l’adresse.');
    const next = this.newLink(emailId);
    await this.db.$transaction([
      this.db.accessLink.upsert({
        where: { trustedEmailId: emailId },
        create: next,
        update: {
          tokenHash: next.tokenHash,
          sealed: next.sealed,
          revokedAt: null,
          rotatedAt: this.clock.now(),
        },
      }),
      this.db.referentSession.updateMany({
        where: { trustedEmailId: emailId, revokedAt: null },
        data: { revokedAt: this.clock.now() },
      }),
    ]);
    await this.record(a, 'trusted.link_regenerated', emailId);
    return (await this.detail(userId)).emails.find((e) => e.id === emailId)!;
  }

  async revokeLink(userId: string, emailId: string, a: Actor): Promise<TrustedEmailView> {
    await this.owned(userId, emailId);
    const now = this.clock.now();
    const res = await this.db.accessLink.updateMany({
      where: { trustedEmailId: emailId, revokedAt: null },
      data: { revokedAt: now },
    });
    if (res.count !== 1) throw conflict('no_active_link', 'Aucun lien actif pour cette adresse.');
    await this.db.referentSession.updateMany({
      where: { trustedEmailId: emailId, revokedAt: null },
      data: { revokedAt: now },
    });
    await this.record(a, 'trusted.link_revoked', emailId);
    return (await this.detail(userId)).emails.find((e) => e.id === emailId)!;
  }

  async revokeSessions(userId: string, a: Actor): Promise<number> {
    if (!(await this.db.trustedUser.findUnique({ where: { id: userId } }))) throw notFound();
    const res = await this.db.referentSession.updateMany({
      where: { trustedUserId: userId, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
    await this.record(a, 'trusted.sessions_revoked', userId, { count: res.count });
    return res.count;
  }
}
