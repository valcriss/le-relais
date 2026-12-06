import type { Db } from '../../db.js';
import type { Clock } from '../../shared/clock.js';
import type { Keyring } from '../../shared/keyring.js';
import type { AuditService } from '../identity/application/audit.service.js';
import { BackupService } from './application/backup.service.js';
import { HealthService, type HealthDeps } from './application/health.service.js';
import { type ContinuityMaintenance, SystemService } from './application/system.service.js';

export interface SystemWiring {
  db: Db;
  clock: Clock;
  keyring: Keyring;
  audit: AuditService;
  continuity: ContinuityMaintenance;
  version: string;
  storageDir: string;
  backupDir: string;
  schedulerIntervalSeconds: number;
  smtpConfigured: boolean;
  agentStatus: HealthDeps['agentStatus'];
}

/** Assemblage commun au serveur, au worker et à la CLI : mêmes services, mêmes contrôles. */
export function composeSystem(w: SystemWiring) {
  const system = new SystemService(w.db, w.clock, w.keyring, w.audit, w.continuity);
  const backups = new BackupService({
    db: w.db,
    clock: w.clock,
    keyring: w.keyring,
    audit: w.audit,
    system,
    storageDir: w.storageDir,
    backupDir: w.backupDir,
    appVersion: w.version,
  });
  const health = new HealthService({
    db: w.db,
    clock: w.clock,
    system,
    backups,
    version: w.version,
    storageDir: w.storageDir,
    schedulerIntervalSeconds: w.schedulerIntervalSeconds,
    smtpConfigured: w.smtpConfigured,
    agentStatus: w.agentStatus,
  });
  return { system, backups, health };
}

export type SystemRuntime = ReturnType<typeof composeSystem>;
