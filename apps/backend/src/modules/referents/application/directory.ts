import type { Db } from '../../../db.js';
import type { Keyring } from '../../../shared/keyring.js';
import type { Clock } from '../../../shared/clock.js';
import { normalizeEmail } from '../../continuity/domain/recipients.js';
import type { ReferentDirectory } from '../../continuity/application/ports.js';
import { linkContext } from './trusted.service.js';

/** Annuaire des personnes de confiance branché sur la base : destinataires réels, liens, révocation à la reprise. */
export class DbReferentDirectory implements ReferentDirectory {
  constructor(
    private readonly db: Db,
    private readonly keyring: Keyring,
    private readonly clock: Clock,
  ) {}

  async addresses(): Promise<{ email: string; firstName: string }[]> {
    const rows = await this.db.trustedEmail.findMany({
      where: { verifiedAt: { not: null }, link: { is: { revokedAt: null } } },
      include: { trustedUser: { select: { firstName: true } } },
      orderBy: { email: 'asc' },
    });
    return rows.map((r) => ({ email: r.email, firstName: r.trustedUser.firstName }));
  }

  async known(): Promise<string[]> {
    return (await this.db.trustedEmail.findMany({ select: { email: true } })).map((r) => r.email);
  }

  async accessToken(email: string): Promise<string | null> {
    const row = await this.db.trustedEmail.findUnique({
      where: { email: normalizeEmail(email) },
      include: { link: true },
    });
    if (!row?.link || row.link.revokedAt) return null;
    return this.keyring.open(row.link.sealed, linkContext(row.id));
  }

  /** Reprise de contrôle : toutes les sessions ouvertes par les liens sont fermées (les liens restent réutilisables). */
  async revokeAll(): Promise<void> {
    await this.db.referentSession.updateMany({
      where: { revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
  }
}
