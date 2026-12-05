import type { Db } from '../../../db.js';
import { type Keyring } from '../../../shared/keyring.js';
import { POLICIES } from '../domain/policies.js';
import { generateRecoveryCode, normalizeRecoveryCode } from '../domain/recovery-code.js';
import type { AuditService } from './audit.service.js';
import type { RequestContext } from './auth.service.js';

type Tx = Parameters<Parameters<Db['$transaction']>[0]>[0];

/** Codes de récupération : dix codes à usage unique, hashés, affichés une seule fois à la génération. */
export class RecoveryCodeService {
  constructor(
    private readonly db: Db,
    private readonly keyring: Keyring,
    private readonly audit: AuditService,
  ) {}

  /** Remplace tous les codes du propriétaire (les anciens cessent d'être valables). Dans la transaction fournie. */
  async replaceIn(tx: Tx, ownerId: string): Promise<string[]> {
    const codes = Array.from({ length: POLICIES.recoveryCodeCount }, generateRecoveryCode);
    await tx.recoveryCode.deleteMany({ where: { ownerId } });
    await tx.recoveryCode.createMany({
      data: codes.map((c) => ({
        ownerId,
        codeHash: this.keyring.hash('recovery', normalizeRecoveryCode(c)),
      })),
    });
    return codes;
  }

  async regenerate(ownerId: string, ctx: RequestContext): Promise<string[]> {
    const codes = await this.db.$transaction((tx) => this.replaceIn(tx, ownerId));
    await this.audit.record({
      actor: ownerId,
      type: 'recovery.regenerate',
      result: 'success',
      correlationId: ctx.correlationId,
    });
    return codes;
  }

  async status(ownerId: string): Promise<{ remaining: number; total: number }> {
    const [remaining, total] = await Promise.all([
      this.db.recoveryCode.count({ where: { ownerId, usedAt: null } }),
      this.db.recoveryCode.count({ where: { ownerId } }),
    ]);
    return { remaining, total };
  }
}
