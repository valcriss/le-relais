import type { SetupStartRequest, SetupStartResponse } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { conflict, forbidden, notFound, validation } from '../../../shared/errors.js';
import type { Keyring } from '../../../shared/keyring.js';
import { safeEqual } from '../../../shared/keyring.js';
import { checkPassword } from '../domain/password-policy.js';
import type { PasswordHasher } from '../infrastructure/password-hasher.js';
import { newTotpSecret, totpQrSvg, totpUri } from '../infrastructure/totp.js';
import type { AuditService } from './audit.service.js';
import { type RequestContext, TOTP_CONTEXT } from './auth.service.js';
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
    const session = await this.sessions.issue(owner.id, 'setup', ctx.userAgent);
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
}
