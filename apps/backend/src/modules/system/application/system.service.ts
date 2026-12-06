import type { BackupSettings } from '@relais/contracts';
import { randomBytes } from 'node:crypto';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { AppError, conflict } from '../../../shared/errors.js';
import type { Keyring } from '../../../shared/keyring.js';
import type { AuditService } from '../../identity/application/audit.service.js';

export interface Actor {
  ownerId: string;
  correlationId: string;
}

/** Maintenance du plan de continuité : le service de continuité décale les échéances à la fin (docs/03). */
export interface ContinuityMaintenance {
  startMaintenance(actor: Actor): Promise<unknown>;
  endMaintenance(actor: Actor): Promise<unknown>;
}

const KEY_CONTEXT = 'system:backup-key';
const ID = 'system';

type StateRow = Awaited<ReturnType<Db['systemState']['findUniqueOrThrow']>>;

/**
 * État technique de la console : maintenance, mode sécurisé (après restauration), clé et réglages de sauvegarde.
 * La maintenance suspend les référents, les nouvelles recettes, le scheduler et les e-mails, sans interrompre les
 * opérations en cours ; elle n'est PAS le verrouillage d'urgence (qui révoque les sessions). Le mode sécurisé,
 * posé par une restauration, ajoute le blocage des agents jusqu'à une validation humaine.
 */
export class SystemService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly keyring: Keyring,
    private readonly audit: AuditService,
    private readonly continuity: ContinuityMaintenance,
  ) {}

  async state(): Promise<StateRow> {
    return this.db.systemState.upsert({ where: { id: ID }, update: {}, create: { id: ID } });
  }

  /** Vrai si les référents, nouvelles recettes, partages, scheduler et e-mails doivent être suspendus. */
  async restricted(): Promise<boolean> {
    const s = await this.db.systemState.findUnique({ where: { id: ID } });
    return !!s && (s.maintenanceAt !== null || s.safeModeAt !== null);
  }

  /** Vrai si les agents doivent être refusés (restauration non encore validée). */
  async safeMode(): Promise<boolean> {
    const s = await this.db.systemState.findUnique({ where: { id: ID } });
    return !!s && s.safeModeAt !== null;
  }

  private record(a: Actor, type: string, metadata?: Record<string, string | number | boolean>) {
    return this.audit.record({
      actor: a.ownerId,
      type,
      result: 'success',
      correlationId: a.correlationId,
      resource: 'system',
      ...(metadata ? { metadata } : {}),
    });
  }

  async startMaintenance(a: Actor): Promise<void> {
    const s = await this.state();
    if (s.maintenanceAt)
      throw conflict('already_in_maintenance', 'La maintenance est déjà en cours.');
    await this.db.systemState.update({
      where: { id: ID },
      data: { maintenanceAt: this.clock.now() },
    });
    // Le plan de continuité entre aussi en maintenance (échéances décalées à la fin) sauf s'il y est déjà.
    await this.continuity.startMaintenance(a).catch(ignoreConflict);
    await this.record(a, 'system.maintenance_started');
  }

  async endMaintenance(a: Actor): Promise<void> {
    const s = await this.state();
    if (!s.maintenanceAt) throw conflict('not_in_maintenance', 'Aucune maintenance en cours.');
    await this.db.systemState.update({ where: { id: ID }, data: { maintenanceAt: null } });
    // En mode sécurisé, le plan reste en maintenance jusqu'à la validation de la restauration.
    if (!s.safeModeAt) await this.continuity.endMaintenance(a).catch(ignoreConflict);
    await this.record(a, 'system.maintenance_ended');
  }

  /** Validation humaine après restauration : reprise des référents, agents, scheduler et e-mails. */
  async releaseSafeMode(a: Actor): Promise<void> {
    const s = await this.state();
    if (!s.safeModeAt) throw conflict('not_in_safe_mode', 'Le mode sécurisé n’est pas actif.');
    await this.db.systemState.update({ where: { id: ID }, data: { safeModeAt: null } });
    if (!s.maintenanceAt) await this.continuity.endMaintenance(a).catch(ignoreConflict);
    await this.record(a, 'system.safe_mode_released');
  }

  async settings(): Promise<BackupSettings> {
    const s = await this.state();
    return {
      autoBackup: s.autoBackup,
      autoEveryHours: s.autoEveryHours,
      keepDaily: s.keepDaily,
      keepWeekly: s.keepWeekly,
      keepMonthly: s.keepMonthly,
    };
  }

  async updateSettings(v: BackupSettings, a: Actor): Promise<BackupSettings> {
    await this.state();
    await this.db.systemState.update({ where: { id: ID }, data: v });
    await this.record(a, 'backup.settings_updated', { ...v });
    return v;
  }

  /** Clé de sauvegarde : créée au premier besoin, scellée par la clé principale ; jamais journalisée. */
  async backupKey(): Promise<Buffer> {
    const s = await this.state();
    if (s.backupKeySealed)
      return Buffer.from(this.keyring.open(s.backupKeySealed, KEY_CONTEXT), 'base64');
    const key = randomBytes(32);
    // Création conditionnelle : deux demandes simultanées ne produisent qu'une clé.
    const claimed = await this.db.systemState.updateMany({
      where: { id: ID, backupKeySealed: null },
      data: { backupKeySealed: this.keyring.seal(key.toString('base64'), KEY_CONTEXT) },
    });
    if (claimed.count === 1) return key;
    const again = await this.db.systemState.findUniqueOrThrow({ where: { id: ID } });
    return Buffer.from(this.keyring.open(again.backupKeySealed!, KEY_CONTEXT), 'base64');
  }

  async keyConfigured(): Promise<boolean> {
    return !!(await this.state()).backupKeySealed;
  }

  async exportKey(a: Actor): Promise<string> {
    const key = (await this.backupKey()).toString('base64');
    await this.record(a, 'backup.key_exported');
    return key;
  }

  async touchScheduler(): Promise<void> {
    await this.state();
    await this.db.systemState.update({
      where: { id: ID },
      data: { schedulerSeenAt: this.clock.now() },
    });
  }
}

function ignoreConflict(e: unknown): void {
  if (e instanceof AppError && ['already_in_maintenance', 'not_in_maintenance'].includes(e.code))
    return;
  throw e;
}
