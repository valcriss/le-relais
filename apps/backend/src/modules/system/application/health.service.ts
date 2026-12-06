import type { HealthCheck, HealthLevel, SystemStatus } from '@relais/contracts';
import { statfs } from 'node:fs/promises';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import type { BackupService } from './backup.service.js';
import type { SystemService } from './system.service.js';

const DAY = 86_400_000;
const worst: HealthLevel[] = ['ok', 'unknown', 'warning', 'critical'];

export interface HealthDeps {
  db: Db;
  clock: Clock;
  system: SystemService;
  backups: BackupService;
  version: string;
  storageDir: string;
  schedulerIntervalSeconds: number;
  smtpConfigured: boolean;
  /** État d'un agent (en ligne, hors ligne, révoqué, en attente). */
  agentStatus: (a: {
    revokedAt: Date | null;
    enrolledAt: Date | null;
    lastSeenAt: Date | null;
  }) => string;
}

const ago = (now: Date, d: Date) => {
  const h = Math.round((now.getTime() - d.getTime()) / 3_600_000);
  return h < 48 ? `il y a ${h} h` : `il y a ${Math.round(h / 24)} j`;
};

/** Santé de la console : constats sobres (jamais de secret ni de détail interne), aussi exposés à Prometheus. */
export class HealthService {
  constructor(private readonly d: HealthDeps) {}

  async ready(): Promise<boolean> {
    try {
      await this.d.db.$queryRawUnsafe('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async checks(): Promise<HealthCheck[]> {
    const { db, clock } = this.d;
    const now = clock.now();
    const out: HealthCheck[] = [];
    const add = (id: string, label: string, level: HealthLevel, detail: string) =>
      out.push({ id, label, level, detail });

    const dbOk = await this.ready();
    add(
      'database',
      'Base de données',
      dbOk ? 'ok' : 'critical',
      dbOk ? 'Joignable.' : 'Injoignable.',
    );
    if (!dbOk) return out;

    const state = await this.d.system.state();
    add(
      'mode',
      'Mode de fonctionnement',
      state.safeModeAt ? 'critical' : state.maintenanceAt ? 'warning' : 'ok',
      state.safeModeAt
        ? 'Mode sécurisé après restauration : référents, agents, e-mails et scheduler bloqués jusqu’à validation.'
        : state.maintenanceAt
          ? 'Maintenance en cours : référents, nouvelles recettes, scheduler et e-mails suspendus.'
          : 'Normal.',
    );

    const seen = state.schedulerSeenAt;
    const limit = this.d.schedulerIntervalSeconds * 3000;
    add(
      'scheduler',
      'Scheduler',
      !seen ? 'unknown' : now.getTime() - seen.getTime() > limit ? 'critical' : 'ok',
      !seen ? 'Aucun passage enregistré.' : `Dernier passage ${ago(now, seen)}.`,
    );

    const lastMail = await db.outbox.findFirst({
      where: { status: 'ACCEPTED', isTest: false },
      orderBy: { acceptedAt: 'desc' },
      select: { acceptedAt: true },
    });
    const dead = await db.outbox.count({ where: { status: 'DEAD' } });
    add(
      'smtp',
      'Messagerie (SMTP)',
      !this.d.smtpConfigured ? 'warning' : dead > 0 ? 'critical' : 'ok',
      !this.d.smtpConfigured
        ? 'Aucun transport SMTP configuré.'
        : dead > 0
          ? `${dead} envoi(s) abandonné(s).`
          : lastMail?.acceptedAt
            ? `Dernier envoi accepté ${ago(now, lastMail.acceptedAt)}.`
            : 'Aucun envoi réel encore.',
    );

    const plan = await db.continuitySettings.findUnique({ where: { id: 1 } });
    const testDue = plan?.lastDeliveryTestAt
      ? now.getTime() - plan.lastDeliveryTestAt.getTime() > plan.testEveryDays * DAY
      : true;
    add(
      'deliverability',
      'Délivrabilité',
      !plan?.lastDeliveryTestAt ? 'unknown' : testDue ? 'warning' : 'ok',
      plan?.lastDeliveryTestAt
        ? `Dernier test ${ago(now, plan.lastDeliveryTestAt)}.`
        : 'Aucun test effectué.',
    );
    add(
      'plan',
      'Plan de continuité',
      plan?.schedulerBlocked ? 'warning' : 'ok',
      plan
        ? `${plan.armed ? 'Armé' : 'Non armé'}${plan.schedulerBlocked ? ', scheduler bloqué' : ''}.`
        : 'Non configuré.',
    );

    const agents = await db.agent.findMany({
      select: { revokedAt: true, enrolledAt: true, lastSeenAt: true, certExpiresAt: true },
    });
    const active = agents.filter((a) => !a.revokedAt && a.enrolledAt);
    const offline = active.filter((a) => this.d.agentStatus(a) !== 'online').length;
    const expiring = active.filter(
      (a) => a.certExpiresAt && a.certExpiresAt.getTime() - now.getTime() < 14 * DAY,
    ).length;
    add(
      'agents',
      'Agents',
      offline > 0 ? 'warning' : 'ok',
      active.length === 0
        ? 'Aucun agent.'
        : `${active.length - offline}/${active.length} en ligne.`,
    );
    add(
      'certificates',
      'Certificats des agents',
      expiring > 0 ? 'warning' : 'ok',
      expiring > 0 ? `${expiring} certificat(s) expirent sous 14 jours.` : 'Valides.',
    );

    try {
      const fs = await statfs(this.d.storageDir);
      const free = Number(fs.bavail) / Math.max(1, Number(fs.blocks));
      add(
        'storage',
        'Stockage des documents',
        free < 0.05 ? 'critical' : free < 0.15 ? 'warning' : 'ok',
        `${Math.round(free * 100)} % d’espace libre.`,
      );
    } catch {
      add('storage', 'Stockage des documents', 'unknown', 'Répertoire non disponible.');
    }

    const backups = await this.d.backups.list();
    const last = backups[0];
    const maxAge = Math.max(2 * state.autoEveryHours * 3_600_000, 2 * DAY);
    const stale = !last || now.getTime() - new Date(last.createdAt).getTime() > maxAge;
    add(
      'backup',
      'Sauvegardes',
      !last
        ? 'warning'
        : stale && state.autoBackup
          ? 'critical'
          : stale
            ? 'warning'
            : last.verifyOk === false
              ? 'critical'
              : 'ok',
      !last
        ? 'Aucune sauvegarde.'
        : `Dernière sauvegarde ${ago(now, new Date(last.createdAt))}${last.verifyOk === false ? ', contrôle en échec' : ''}.`,
    );
    add(
      'independent-copy',
      'Copie indépendante',
      'warning',
      'Aucune destination distante : copiez régulièrement les sauvegardes hors de ce serveur.',
    );
    return out;
  }

  async status(): Promise<SystemStatus> {
    const state = await this.d.system.state();
    const backups = await this.d.backups.list();
    return {
      version: this.d.version,
      now: this.d.clock.now().toISOString(),
      maintenanceAt: state.maintenanceAt?.toISOString() ?? null,
      safeModeAt: state.safeModeAt?.toISOString() ?? null,
      checks: await this.checks(),
      backups: {
        settings: await this.d.system.settings(),
        keyConfigured: !!state.backupKeySealed,
        count: backups.length,
        lastAt: backups[0]?.createdAt ?? null,
        independentCopy: false,
      },
    };
  }

  /** Format texte Prometheus : états agrégés uniquement, aucune donnée de contenu. */
  async metrics(): Promise<string> {
    const checks = await this.checks();
    const state = await this.d.system.state();
    const backups = await this.d.backups.list();
    const lines = [
      '# TYPE relais_up gauge',
      'relais_up 1',
      '# TYPE relais_check_level gauge',
      ...checks.map((c) => `relais_check_level{check="${c.id}"} ${worst.indexOf(c.level)}`),
      '# TYPE relais_maintenance gauge',
      `relais_maintenance ${state.maintenanceAt ? 1 : 0}`,
      '# TYPE relais_safe_mode gauge',
      `relais_safe_mode ${state.safeModeAt ? 1 : 0}`,
      '# TYPE relais_backup_last_timestamp_seconds gauge',
      `relais_backup_last_timestamp_seconds ${backups[0] ? Math.floor(new Date(backups[0].createdAt).getTime() / 1000) : 0}`,
      '# TYPE relais_backups gauge',
      `relais_backups ${backups.length}`,
    ];
    return lines.join('\n') + '\n';
  }
}
