import type { SessionStage } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { type Keyring, randomToken, safeEqual } from '../../../shared/keyring.js';
import { POLICIES } from '../domain/policies.js';

export interface IssuedSession {
  token: string;
  csrfToken: string;
  id: string;
  maxAgeMs: number;
}

export interface ActiveSession {
  id: string;
  ownerId: string;
  stage: SessionStage;
  csrfHash: string;
  reauthAt: Date | null;
}

export class SessionService {
  constructor(
    private readonly db: Db,
    private readonly keyring: Keyring,
    private readonly clock: Clock,
  ) {}

  private lifetime(stage: SessionStage): number {
    return stage === 'setup'
      ? POLICIES.setupSessionMs
      : stage === 'mfa_pending'
        ? POLICIES.mfaPendingMs
        : POLICIES.fullAbsoluteMs;
  }

  /** Toute ouverture ou élévation émet un NOUVEAU jeton (anti-fixation) ; les jetons ne sont jamais stockés en clair. */
  async issue(ownerId: string, stage: SessionStage, userAgent?: string): Promise<IssuedSession> {
    const now = this.clock.now();
    const token = randomToken();
    const csrfToken = randomToken();
    const maxAgeMs = this.lifetime(stage);
    const row = await this.db.session.create({
      data: {
        ownerId,
        stage,
        tokenHash: this.keyring.hash('session', token),
        csrfHash: this.keyring.hash('csrf', csrfToken),
        lastSeenAt: now,
        expiresAt: new Date(now.getTime() + maxAgeMs),
        reauthAt: stage === 'full' ? now : null,
        userAgent: userAgent?.slice(0, 200) ?? null,
      },
    });
    return { token, csrfToken, id: row.id, maxAgeMs };
  }

  async authenticate(token: string): Promise<ActiveSession | null> {
    const row = await this.db.session.findUnique({
      where: { tokenHash: this.keyring.hash('session', token) },
    });
    if (!row || row.revokedAt) return null;
    const now = this.clock.now();
    if (row.expiresAt <= now) return null;
    if (row.stage === 'full' && now.getTime() - row.lastSeenAt.getTime() >= POLICIES.fullIdleMs) {
      return null;
    }
    await this.db.session.update({ where: { id: row.id }, data: { lastSeenAt: now } });
    return {
      id: row.id,
      ownerId: row.ownerId,
      stage: row.stage,
      csrfHash: row.csrfHash,
      reauthAt: row.reauthAt,
    };
  }

  checkCsrf(session: ActiveSession, csrfToken: string | undefined): boolean {
    return !!csrfToken && safeEqual(session.csrfHash, this.keyring.hash('csrf', csrfToken));
  }

  /** Rotation : l'ancienne session est révoquée, une nouvelle est émise au niveau demandé. */
  async upgrade(
    old: ActiveSession,
    stage: SessionStage,
    userAgent?: string,
  ): Promise<IssuedSession> {
    await this.revoke(old.id);
    return this.issue(old.ownerId, stage, userAgent);
  }

  async markReauthenticated(id: string): Promise<void> {
    await this.db.session.update({ where: { id }, data: { reauthAt: this.clock.now() } });
  }

  hasRecentAuth(session: ActiveSession): boolean {
    return (
      !!session.reauthAt &&
      this.clock.now().getTime() - session.reauthAt.getTime() < POLICIES.reauthWindowMs
    );
  }

  async revoke(id: string): Promise<void> {
    await this.db.session.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
  }

  async revokeOwned(ownerId: string, id: string): Promise<boolean> {
    const r = await this.db.session.updateMany({
      where: { id, ownerId, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
    return r.count === 1;
  }

  async revokeAllExcept(ownerId: string, exceptId: string): Promise<number> {
    const r = await this.db.session.updateMany({
      where: { ownerId, revokedAt: null, id: { not: exceptId } },
      data: { revokedAt: this.clock.now() },
    });
    return r.count;
  }

  async list(ownerId: string, currentId: string) {
    const now = this.clock.now();
    const rows = await this.db.session.findMany({
      where: { ownerId, stage: 'full', revokedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      lastSeenAt: r.lastSeenAt.toISOString(),
      userAgent: r.userAgent,
      current: r.id === currentId,
    }));
  }
}
