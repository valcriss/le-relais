import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import type { PasskeySummary } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { conflict, invalidCredentials, notFound } from '../../../shared/errors.js';
import type { WebAuthn } from '../infrastructure/webauthn.js';
import type { AuditService } from './audit.service.js';
import type { RequestContext } from './auth.service.js';
import type { ActiveSession, SessionService } from './session.service.js';

type PasskeyRow = {
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  deviceType: string;
  backedUp: boolean;
};

const summary = (p: PasskeyRow): PasskeySummary => ({
  id: p.id,
  name: p.name,
  createdAt: p.createdAt.toISOString(),
  lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
  deviceType: p.deviceType,
  backedUp: p.backedUp,
});

/** Passkeys WebAuthn du propriétaire : enrôlement, authentification (user verification exigée), gestion. */
export class PasskeyService {
  constructor(
    private readonly db: Db,
    private readonly webauthn: WebAuthn,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  async count(ownerId: string): Promise<number> {
    return this.db.passkey.count({ where: { ownerId } });
  }

  async list(ownerId: string): Promise<PasskeySummary[]> {
    const rows = await this.db.passkey.findMany({
      where: { ownerId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(summary);
  }

  async registrationOptions(session: ActiveSession): Promise<Record<string, unknown>> {
    const owner = await this.db.owner.findUniqueOrThrow({ where: { id: session.ownerId } });
    const existing = await this.db.passkey.findMany({ where: { ownerId: owner.id } });
    const options = await this.webauthn.registrationOptions(
      { id: owner.id, email: owner.email, displayName: `${owner.firstName} ${owner.lastName}` },
      existing,
    );
    await this.sessions.setChallenge(session.id, 'register', options.challenge);
    return options as unknown as Record<string, unknown>;
  }

  async finishRegistration(
    session: ActiveSession,
    response: Record<string, unknown>,
    name: string | undefined,
    ctx: RequestContext,
  ): Promise<PasskeySummary> {
    const challenge = await this.sessions.takeChallenge(session.id, 'register');
    const registered = challenge
      ? await this.webauthn.verifyRegistration(
          response as unknown as RegistrationResponseJSON,
          challenge,
        )
      : null;
    if (!registered) {
      await this.audit.record({
        actor: session.ownerId,
        type: 'passkey.register',
        result: 'failure',
        correlationId: ctx.correlationId,
      });
      throw invalidCredentials();
    }
    if (await this.db.passkey.findUnique({ where: { credentialId: registered.credentialId } })) {
      throw conflict('passkey_exists', 'Cette Passkey est déjà enregistrée.');
    }
    const position = (await this.count(session.ownerId)) + 1;
    const row = await this.db.passkey.create({
      data: {
        ownerId: session.ownerId,
        credentialId: registered.credentialId,
        publicKey: registered.publicKey,
        counter: registered.counter,
        transports: registered.transports,
        name: name?.trim() || `Passkey ${position}`,
        deviceType: registered.deviceType,
        backedUp: registered.backedUp,
      },
    });
    await this.audit.record({
      actor: session.ownerId,
      type: 'passkey.register',
      result: 'success',
      correlationId: ctx.correlationId,
      resource: row.id,
    });
    return summary(row);
  }

  async authenticationOptions(session: ActiveSession): Promise<Record<string, unknown>> {
    const passkeys = await this.db.passkey.findMany({ where: { ownerId: session.ownerId } });
    const options = await this.webauthn.authenticationOptions(passkeys);
    await this.sessions.setChallenge(session.id, 'login', options.challenge);
    return options as unknown as Record<string, unknown>;
  }

  /** Vrai si l'assertion est valide pour une Passkey du propriétaire (compteur mis à jour). */
  async verifyAuthentication(
    session: ActiveSession,
    response: Record<string, unknown>,
  ): Promise<boolean> {
    const challenge = await this.sessions.takeChallenge(session.id, 'login');
    if (!challenge) return false;
    const credentialId = response['id'];
    const row =
      typeof credentialId === 'string'
        ? await this.db.passkey.findUnique({ where: { credentialId } })
        : null;
    if (!row || row.ownerId !== session.ownerId) return false;
    const newCounter = await this.webauthn.verifyAuthentication(
      response as unknown as AuthenticationResponseJSON,
      challenge,
      {
        credentialId: row.credentialId,
        publicKey: new Uint8Array(row.publicKey),
        counter: Number(row.counter),
        transports: row.transports,
      },
    );
    if (newCounter === null) return false;
    await this.db.passkey.update({
      where: { id: row.id },
      data: { counter: newCounter, lastUsedAt: this.clock.now() },
    });
    return true;
  }

  /** La dernière Passkey ne peut pas être supprimée : l'accès sans elle exigerait la récupération hors ligne. */
  async remove(ownerId: string, id: string, ctx: RequestContext): Promise<void> {
    const removed = await this.db.$transaction(async (tx) => {
      const mine = await tx.passkey.findMany({ where: { ownerId } });
      if (!mine.some((p) => p.id === id)) throw notFound();
      if (mine.length === 1) {
        throw conflict('last_passkey', 'La dernière Passkey ne peut pas être supprimée.');
      }
      return tx.passkey.delete({ where: { id } });
    });
    await this.audit.record({
      actor: ownerId,
      type: 'passkey.remove',
      result: 'success',
      correlationId: ctx.correlationId,
      resource: removed.id,
    });
  }
}
