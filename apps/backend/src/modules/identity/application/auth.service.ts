import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { invalidCredentials, tooManyAttempts } from '../../../shared/errors.js';
import { type Keyring, randomToken } from '../../../shared/keyring.js';
import { POLICIES } from '../domain/policies.js';
import { normalizeRecoveryCode } from '../domain/recovery-code.js';
import type { PasswordHasher } from '../infrastructure/password-hasher.js';
import { verifyTotp } from '../infrastructure/totp.js';
import type { AuditService } from './audit.service.js';
import type { LoginHistoryService } from './login-history.service.js';
import type { PasskeyService } from './passkey.service.js';
import type { ActiveSession, IssuedSession, SessionService } from './session.service.js';

export interface RequestContext {
  correlationId: string;
  userAgent?: string;
  ip?: string;
}

export const TOTP_CONTEXT = 'owner-totp';

export class AuthService {
  // Empreinte factice réelle : le temps de réponse ne révèle pas si l'adresse existe.
  private readonly dummyHash: Promise<string>;

  constructor(
    private readonly db: Db,
    private readonly keyring: Keyring,
    private readonly clock: Clock,
    private readonly hasher: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly passkeys: PasskeyService,
    private readonly history: LoginHistoryService,
  ) {
    this.dummyHash = hasher.hash(randomToken());
  }

  async login(email: string, password: string, ctx: RequestContext): Promise<IssuedSession> {
    const owner = await this.db.owner.findUnique({ where: { email: email.trim().toLowerCase() } });
    const eligible = !!owner && owner.setupComplete;
    const now = this.clock.now();
    if (eligible && owner.lockedUntil && owner.lockedUntil > now) {
      await this.audit.record({
        actor: 'anonyme',
        type: 'auth.login',
        result: 'failure',
        correlationId: ctx.correlationId,
        metadata: { reason: 'locked' },
      });
      throw tooManyAttempts();
    }
    const ok = await this.hasher.verify(
      eligible ? owner.passwordHash : await this.dummyHash,
      password,
    );
    if (!eligible || !ok) {
      if (eligible) {
        await this.registerFailure(owner.id);
        await this.history.record(owner.id, 'failure', 'password', ctx);
      }
      await this.audit.record({
        actor: 'anonyme',
        type: 'auth.login',
        result: 'failure',
        correlationId: ctx.correlationId,
        metadata: { reason: 'credentials' },
      });
      throw invalidCredentials();
    }
    await this.audit.record({
      actor: owner.id,
      type: 'auth.login.password',
      result: 'success',
      correlationId: ctx.correlationId,
    });
    return this.sessions.issue(owner.id, 'mfa_pending', ctx.userAgent, ctx.ip);
  }

  /** Second facteur TOTP après le mot de passe : élève la session (nouveau jeton). */
  async verifyTotpLogin(
    session: ActiveSession,
    code: string,
    ctx: RequestContext,
  ): Promise<IssuedSession> {
    try {
      await this.checkTotp(session.ownerId, code, ctx, 'auth.totp');
    } catch (e) {
      await this.history.record(session.ownerId, 'failure', 'totp', ctx);
      throw e;
    }
    return this.completeLogin(session, 'totp', ctx);
  }

  /** Assertion WebAuthn (user verification exigée) après le mot de passe : élève la session. */
  async verifyPasskeyLogin(
    session: ActiveSession,
    response: Record<string, unknown>,
    ctx: RequestContext,
  ): Promise<IssuedSession> {
    await this.assertNotLocked(session.ownerId, ctx, 'auth.passkey');
    if (!(await this.passkeys.verifyAuthentication(session, response))) {
      await this.registerFailure(session.ownerId);
      await this.history.record(session.ownerId, 'failure', 'passkey', ctx);
      await this.audit.record({
        actor: session.ownerId,
        type: 'auth.passkey',
        result: 'failure',
        correlationId: ctx.correlationId,
      });
      throw invalidCredentials();
    }
    await this.resetFailures(session.ownerId);
    return this.completeLogin(session, 'passkey', ctx);
  }

  private async completeLogin(
    session: ActiveSession,
    method: 'totp' | 'passkey' | 'recovery',
    ctx: RequestContext,
  ): Promise<IssuedSession> {
    await this.audit.record({
      actor: session.ownerId,
      type: 'auth.login',
      result: 'success',
      correlationId: ctx.correlationId,
      metadata: { method },
    });
    await this.history.record(session.ownerId, 'success', method, ctx);
    const issued = await this.sessions.upgrade(session, 'full', ctx.userAgent, ctx.ip);
    await this.history.notifyNewLogin(session.ownerId, method, ctx);
    return issued;
  }

  /** Code de secours à usage unique, consommé atomiquement. */
  async verifyRecoveryLogin(
    session: ActiveSession,
    code: string,
    ctx: RequestContext,
  ): Promise<IssuedSession> {
    await this.assertNotLocked(session.ownerId, ctx, 'auth.recovery');
    const hash = this.keyring.hash('recovery', normalizeRecoveryCode(code));
    const consumed = await this.db.recoveryCode.updateMany({
      where: { ownerId: session.ownerId, codeHash: hash, usedAt: null },
      data: { usedAt: this.clock.now() },
    });
    if (consumed.count !== 1) {
      await this.registerFailure(session.ownerId);
      await this.history.record(session.ownerId, 'failure', 'recovery', ctx);
      await this.audit.record({
        actor: session.ownerId,
        type: 'auth.recovery',
        result: 'failure',
        correlationId: ctx.correlationId,
      });
      throw invalidCredentials();
    }
    await this.resetFailures(session.ownerId);
    return this.completeLogin(session, 'recovery', ctx);
  }

  /** Réauthentification récente (action sensible) par un nouveau code TOTP. */
  async stepUp(session: ActiveSession, code: string, ctx: RequestContext): Promise<void> {
    await this.checkTotp(session.ownerId, code, ctx, 'auth.step-up');
    await this.sessions.markReauthenticated(session.id);
    await this.audit.record({
      actor: session.ownerId,
      type: 'auth.step-up',
      result: 'success',
      correlationId: ctx.correlationId,
    });
  }

  /** Vérifie un code TOTP avec protection de rejeu et verrouillage progressif. */
  async checkTotp(
    ownerId: string,
    code: string,
    ctx: RequestContext,
    auditType: string,
  ): Promise<void> {
    await this.assertNotLocked(ownerId, ctx, auditType);
    const owner = await this.db.owner.findUniqueOrThrow({ where: { id: ownerId } });
    const secret = this.keyring.open(owner.totpSecretEnc, TOTP_CONTEXT);
    const step = verifyTotp(secret, code, this.clock.now());
    // Un pas n'est consommable qu'une fois : mise à jour conditionnelle atomique (aussi sûre
    // en cas de requêtes simultanées), qui refuse tout pas déjà utilisé ou antérieur.
    const claimed =
      step === null
        ? { count: 0 }
        : await this.db.owner.updateMany({
            where: {
              id: ownerId,
              OR: [{ totpLastStep: null }, { totpLastStep: { lt: BigInt(step) } }],
            },
            data: { totpLastStep: BigInt(step) },
          });
    if (claimed.count !== 1) {
      await this.registerFailure(ownerId);
      await this.audit.record({
        actor: ownerId,
        type: auditType,
        result: 'failure',
        correlationId: ctx.correlationId,
        metadata: { reason: step === null ? 'invalid' : 'replay' },
      });
      throw invalidCredentials();
    }
    await this.resetFailures(ownerId);
  }

  private async assertNotLocked(ownerId: string, ctx: RequestContext, type: string): Promise<void> {
    const owner = await this.db.owner.findUniqueOrThrow({ where: { id: ownerId } });
    if (owner.lockedUntil && owner.lockedUntil > this.clock.now()) {
      await this.audit.record({
        actor: ownerId,
        type,
        result: 'failure',
        correlationId: ctx.correlationId,
        metadata: { reason: 'locked' },
      });
      throw tooManyAttempts();
    }
  }

  private async registerFailure(ownerId: string): Promise<void> {
    const owner = await this.db.owner.update({
      where: { id: ownerId },
      data: { failedAttempts: { increment: 1 } },
    });
    if (owner.failedAttempts >= POLICIES.maxFailures) {
      await this.db.owner.update({
        where: { id: ownerId },
        data: {
          failedAttempts: 0,
          lockedUntil: new Date(this.clock.now().getTime() + POLICIES.lockoutMs),
        },
      });
    }
  }

  private async resetFailures(ownerId: string): Promise<void> {
    await this.db.owner.update({
      where: { id: ownerId },
      data: { failedAttempts: 0, lockedUntil: null },
    });
  }
}
