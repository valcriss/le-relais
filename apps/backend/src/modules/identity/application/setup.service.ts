import type {
  PasskeySummary,
  SetupProgress,
  SetupStartRequest,
  SetupStartResponse,
} from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { conflict, forbidden, notFound, validation } from '../../../shared/errors.js';
import type { Keyring } from '../../../shared/keyring.js';
import { safeEqual } from '../../../shared/keyring.js';
import { POLICIES } from '../domain/policies.js';
import { checkPassword } from '../domain/password-policy.js';
import type { PasswordHasher } from '../infrastructure/password-hasher.js';
import { newTotpSecret, totpQrSvg, totpUri } from '../infrastructure/totp.js';
import type { AuditService } from './audit.service.js';
import { type RequestContext, TOTP_CONTEXT } from './auth.service.js';
import type { LoginHistoryService } from './login-history.service.js';
import type { PasskeyService } from './passkey.service.js';
import type { RecoveryCodeService } from './recovery-code.service.js';
import type { ActiveSession, IssuedSession, SessionService } from './session.service.js';

// Clé de verrou consultatif : sérialise les démarrages concurrents de l'assistant.
const SETUP_LOCK = 7_340_001;

export class SetupService {
  constructor(
    private readonly db: Db,
    private readonly keyring: Keyring,
    private readonly clock: Clock,
    private readonly hasher: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly setupToken: string,
    private readonly passkeys: PasskeyService,
    private readonly recoveryCodes: RecoveryCodeService,
    private readonly history: LoginHistoryService,
    private readonly auth: {
      checkTotp: (ownerId: string, code: string, ctx: RequestContext, t: string) => Promise<void>;
    },
  ) {}

  async isClosed(): Promise<boolean> {
    return (await this.db.owner.count({ where: { setupComplete: true } })) > 0;
  }

  /** Étape 1 : jeton de setup + création du propriétaire (non opérationnel) + secret TOTP. */
  async start(
    input: SetupStartRequest,
    ctx: RequestContext,
  ): Promise<{ session: IssuedSession; body: Omit<SetupStartResponse, 'csrfToken'> }> {
    if (await this.isClosed()) throw notFound();
    if (!safeEqual(input.setupToken, this.setupToken)) {
      await this.audit.record({
        actor: 'anonyme',
        type: 'setup.start',
        result: 'failure',
        correlationId: ctx.correlationId,
        metadata: { reason: 'token' },
      });
      throw forbidden('setup_token_invalid');
    }
    if (input.password !== input.passwordConfirmation)
      throw validation('La confirmation du mot de passe ne correspond pas.');
    const email = input.email.trim().toLowerCase();
    const policy = checkPassword(input.password, email);
    if (policy) throw validation(policy);

    const passwordHash = await this.hasher.hash(input.password);
    const secret = newTotpSecret();
    const owner = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SETUP_LOCK})`;
      if ((await tx.owner.count({ where: { setupComplete: true } })) > 0) throw notFound();
      // Un setup abandonné (non terminé) est remplacé : l'assistant reste réutilisable.
      await tx.owner.deleteMany({ where: { setupComplete: false } });
      return tx.owner.create({
        data: {
          email,
          firstName: input.firstName.trim(),
          lastName: input.lastName.trim(),
          passwordHash,
          totpSecretEnc: this.keyring.seal(secret, TOTP_CONTEXT),
        },
      });
    });
    const session = await this.sessions.issue(owner.id, 'setup', ctx.userAgent, ctx.ip);
    await this.audit.record({
      actor: owner.id,
      type: 'setup.start',
      result: 'success',
      correlationId: ctx.correlationId,
    });
    const uri = totpUri(secret, email);
    return { session, body: { totpUri: uri, totpQrSvg: await totpQrSvg(uri) } };
  }

  /** Étape 2 : validation d'un code TOTP prouvant que l'application est enrôlée. */
  async confirmTotp(session: ActiveSession, code: string, ctx: RequestContext): Promise<void> {
    const owner = await this.db.owner.findUniqueOrThrow({ where: { id: session.ownerId } });
    if (owner.setupComplete) throw notFound();
    if (owner.totpConfirmedAt) throw conflict('totp_already_confirmed', 'Le TOTP est déjà validé.');
    await this.auth.checkTotp(owner.id, code, ctx, 'setup.totp');
    await this.db.owner.update({
      where: { id: owner.id },
      data: { totpConfirmedAt: this.clock.now() },
    });
    await this.audit.record({
      actor: owner.id,
      type: 'setup.totp',
      result: 'success',
      correlationId: ctx.correlationId,
    });
  }

  /** Propriétaire de la session de setup ; 404 si l'assistant est déjà fermé. */
  private async openOwner(session: ActiveSession) {
    const owner = await this.db.owner.findUniqueOrThrow({ where: { id: session.ownerId } });
    if (owner.setupComplete) throw notFound();
    return owner;
  }

  private async requireTotp(session: ActiveSession) {
    const owner = await this.openOwner(session);
    if (!owner.totpConfirmedAt) throw conflict('totp_required', "Validez d'abord le TOTP.");
    return owner;
  }

  async progress(session: ActiveSession): Promise<SetupProgress> {
    const owner = await this.openOwner(session);
    return {
      totpConfirmed: !!owner.totpConfirmedAt,
      passkeys: await this.passkeys.count(owner.id),
      recoveryCodesGenerated:
        (await this.recoveryCodes.status(owner.id)).total === POLICIES.recoveryCodeCount,
    };
  }

  /** Étape 3 : options d'enrôlement Passkey (après le TOTP). */
  async passkeyOptions(session: ActiveSession): Promise<Record<string, unknown>> {
    await this.requireTotp(session);
    return this.passkeys.registrationOptions(session);
  }

  async passkeyVerify(
    session: ActiveSession,
    response: Record<string, unknown>,
    name: string | undefined,
    ctx: RequestContext,
  ): Promise<PasskeySummary> {
    await this.requireTotp(session);
    return this.passkeys.finishRegistration(session, response, name, ctx);
  }

  /** Étape 4 : dix codes de récupération, affichés une seule fois (un nouvel appel remplace les précédents). */
  async generateRecoveryCodes(session: ActiveSession, ctx: RequestContext): Promise<string[]> {
    const owner = await this.requireTotp(session);
    if ((await this.passkeys.count(owner.id)) < 1) {
      throw conflict('passkey_required', 'Enregistrez au moins une Passkey.');
    }
    const codes = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SETUP_LOCK})`;
      if ((await tx.owner.count({ where: { setupComplete: true } })) > 0) throw notFound();
      return this.recoveryCodes.replaceIn(tx, owner.id);
    });
    await this.audit.record({
      actor: owner.id,
      type: 'setup.recovery-codes',
      result: 'success',
      correlationId: ctx.correlationId,
    });
    return codes;
  }

  /**
   * Étape finale : n'ouvre l'installation que si TOTP confirmé, au moins une Passkey et les dix codes
   * générés — sous verrou et en transaction. L'assistant est ensuite définitivement fermé (404).
   */
  async complete(session: ActiveSession, ctx: RequestContext): Promise<IssuedSession> {
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SETUP_LOCK})`;
      const owner = await tx.owner.findUniqueOrThrow({ where: { id: session.ownerId } });
      if (owner.setupComplete || (await tx.owner.count({ where: { setupComplete: true } })) > 0) {
        throw notFound();
      }
      const [passkeys, codes] = await Promise.all([
        tx.passkey.count({ where: { ownerId: owner.id } }),
        tx.recoveryCode.count({ where: { ownerId: owner.id, usedAt: null } }),
      ]);
      if (!owner.totpConfirmedAt || passkeys < 1 || codes !== POLICIES.recoveryCodeCount) {
        throw conflict('setup_incomplete', "L'installation n'est pas complète.");
      }
      await tx.owner.update({ where: { id: owner.id }, data: { setupComplete: true } });
    });
    await this.audit.record({
      actor: session.ownerId,
      type: 'setup.complete',
      result: 'success',
      correlationId: ctx.correlationId,
    });
    await this.history.record(session.ownerId, 'success', 'setup', ctx);
    return this.sessions.upgrade(session, 'full', ctx.userAgent, ctx.ip);
  }
}
