import {
  AGENT_PROTO,
  type AgentStatus,
  type AgentView,
  type ResourceKind,
  type EnrollmentCreated,
} from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { conflict, notFound, unauthorized, validation } from '../../../shared/errors.js';
import { type Keyring, randomToken } from '../../../shared/keyring.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import { type AuthorityService, fingerprintDer } from './authority.service.js';

export interface Actor {
  ownerId: string;
  correlationId: string;
}

/** Un agent est « en ligne » s'il a émis un battement de cœur récemment (heartbeat proposé : 30 s). */
export const ONLINE_WINDOW_MS = 90_000;
export const ENROLLMENT_TTL_MS = 24 * 3_600_000;
const RENEW_BEFORE_MS = 30 * 86_400_000;

export interface Heartbeat {
  version: string;
  proto: number;
  health?: Record<string, string | number>;
  resources: {
    id: string;
    kind: ResourceKind;
    label: string;
    available: boolean;
    freeBytes?: number | null;
    disruptive?: boolean;
  }[];
}

export interface AuthedAgent {
  id: string;
  name: string;
  proto: number | null;
}

type Row = NonNullable<Awaited<ReturnType<AgentService['load']>>>;

/** Agents techniques : enrôlement à usage unique, identité par certificat, battement de cœur, révocation. */
export class AgentService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly keyring: Keyring,
    private readonly authority: AuthorityService,
    private readonly audit: AuditService,
    private readonly consoleUrl: string,
    private readonly caSha256: () => Promise<string>,
  ) {}

  private load(id: string) {
    return this.db.agent.findUnique({
      where: { id },
      include: { resources: { orderBy: { resourceId: 'asc' } } },
    });
  }

  private status(a: {
    revokedAt: Date | null;
    enrolledAt: Date | null;
    lastSeenAt: Date | null;
  }): AgentStatus {
    if (a.revokedAt) return 'revoked';
    if (!a.enrolledAt) return 'pending';
    return a.lastSeenAt && this.clock.now().getTime() - a.lastSeenAt.getTime() <= ONLINE_WINDOW_MS
      ? 'online'
      : 'offline';
  }

  statusOf = (a: Parameters<AgentService['status']>[0]) => this.status(a);

  private view(a: Row): AgentView {
    return {
      id: a.id,
      name: a.name,
      status: this.status(a),
      version: a.version,
      proto: a.proto,
      compatible: a.proto === null || a.proto === AGENT_PROTO,
      enrolledAt: a.enrolledAt?.toISOString() ?? null,
      lastSeenAt: a.lastSeenAt?.toISOString() ?? null,
      certExpiresAt: a.certExpiresAt?.toISOString() ?? null,
      health: a.health as Record<string, string | number>,
      resources: a.resources.map((r) => ({
        id: r.resourceId,
        kind: r.kind as ResourceKind,
        label: r.label,
        available: r.available,
        freeBytes: r.freeBytes === null ? null : Number(r.freeBytes),
        disruptive: r.disruptive,
      })),
    };
  }

  private record(actor: string, type: string, resource: string, correlationId: string) {
    return this.audit.record({ actor, type, result: 'success', correlationId, resource });
  }

  async list(): Promise<AgentView[]> {
    const rows = await this.db.agent.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      include: { resources: { orderBy: { resourceId: 'asc' } } },
    });
    return rows.map((r) => this.view(r));
  }

  async get(id: string): Promise<AgentView> {
    const row = await this.load(id);
    if (!row) throw notFound();
    return this.view(row);
  }

  /** Crée l'agent en attente et un jeton d'enrôlement à usage unique (24 h), hashé en base. */
  async createEnrollment(name: string, a: Actor): Promise<EnrollmentCreated> {
    const now = this.clock.now();
    const token = randomToken();
    const agent = await this.db.agent.create({
      data: {
        name: name.trim(),
        enrollments: {
          create: {
            tokenHash: this.keyring.hash('agent-enrollment', token),
            expiresAt: new Date(now.getTime() + ENROLLMENT_TTL_MS),
          },
        },
      },
      include: { resources: true },
    });
    await this.record(a.ownerId, 'agent.enrollment_created', `agent:${agent.id}`, a.correlationId);
    return {
      agent: this.view(agent),
      token,
      expiresAt: new Date(now.getTime() + ENROLLMENT_TTL_MS).toISOString(),
      consoleUrl: this.consoleUrl,
      caSha256: await this.caSha256(),
    };
  }

  /** Échange le jeton contre un certificat client. Consommation atomique : un second usage est refusé. */
  async enroll(
    token: string,
    csr: string,
    info: { version: string; proto: number },
    correlationId: string,
  ) {
    if (info.proto !== AGENT_PROTO) {
      throw conflict('agent_incompatible', 'Version de protocole non prise en charge.');
    }
    const now = this.clock.now();
    const tokenHash = this.keyring.hash('agent-enrollment', token);
    const claimed = await this.db.agentEnrollment.updateMany({
      where: { tokenHash, usedAt: null, expiresAt: { gt: now }, agent: { revokedAt: null } },
      data: { usedAt: now },
    });
    // Message identique pour inconnu, expiré, déjà utilisé ou agent révoqué.
    if (claimed.count !== 1) throw unauthorized();
    const enrollment = await this.db.agentEnrollment.findUniqueOrThrow({ where: { tokenHash } });
    let issued;
    try {
      issued = await this.authority.signClient(csr, enrollment.agentId);
    } catch (e) {
      // CSR refusée : le jeton reste utilisable (l'opérateur corrige son agent sans refaire l'enrôlement).
      await this.db.agentEnrollment.update({ where: { tokenHash }, data: { usedAt: null } });
      throw e;
    }
    await this.db.agent.update({
      where: { id: enrollment.agentId },
      data: {
        certFingerprint: issued.fingerprint,
        certExpiresAt: issued.notAfter,
        enrolledAt: now,
        version: info.version,
        proto: info.proto,
        lastSeenAt: now,
      },
    });
    await this.record(
      `agent:${enrollment.agentId}`,
      'agent.enrolled',
      `agent:${enrollment.agentId}`,
      correlationId,
    );
    return { agentId: enrollment.agentId, certPem: issued.certPem, notAfter: issued.notAfter };
  }

  /** Identité par certificat client : empreinte connue, non révoquée, non expirée. */
  async authenticate(der: Uint8Array): Promise<AuthedAgent> {
    const agent = await this.db.agent.findUnique({
      where: { certFingerprint: fingerprintDer(der) },
    });
    const now = this.clock.now();
    if (!agent || agent.revokedAt || !agent.certExpiresAt || agent.certExpiresAt <= now) {
      throw unauthorized();
    }
    return { id: agent.id, name: agent.name, proto: agent.proto };
  }

  /** Battement de cœur : version, santé et ressources déclarées localement (les absentes sont retirées). */
  async heartbeat(agent: AuthedAgent, hb: Heartbeat) {
    const now = this.clock.now();
    if (hb.proto !== AGENT_PROTO) {
      throw conflict('agent_incompatible', 'Version de protocole non prise en charge.');
    }
    const ids = hb.resources.map((r) => r.id);
    if (new Set(ids).size !== ids.length) throw validation('Ressources en double.');
    await this.db.$transaction([
      this.db.agent.update({
        where: { id: agent.id },
        data: { version: hb.version, proto: hb.proto, lastSeenAt: now, health: hb.health ?? {} },
      }),
      this.db.agentResource.deleteMany({
        where: { agentId: agent.id, resourceId: { notIn: ids } },
      }),
      ...hb.resources.map((r) =>
        this.db.agentResource.upsert({
          where: { agentId_resourceId: { agentId: agent.id, resourceId: r.id } },
          create: {
            agentId: agent.id,
            resourceId: r.id,
            kind: r.kind,
            label: r.label,
            available: r.available,
            freeBytes: r.freeBytes ?? null,
            disruptive: r.disruptive ?? false,
          },
          update: {
            kind: r.kind,
            label: r.label,
            available: r.available,
            freeBytes: r.freeBytes ?? null,
            disruptive: r.disruptive ?? false,
          },
        }),
      ),
    ]);
    const row = await this.db.agent.findUniqueOrThrow({ where: { id: agent.id } });
    return {
      intervalSeconds: 30,
      renewCertificate:
        !!row.certExpiresAt && row.certExpiresAt.getTime() - now.getTime() < RENEW_BEFORE_MS,
    };
  }

  /** Renouvellement du certificat : l'ancien devient immédiatement invalide (nouvelle empreinte). */
  async renew(agent: AuthedAgent, csr: string, correlationId: string) {
    const issued = await this.authority.signClient(csr, agent.id);
    await this.db.agent.update({
      where: { id: agent.id },
      data: { certFingerprint: issued.fingerprint, certExpiresAt: issued.notAfter },
    });
    await this.record(`agent:${agent.id}`, 'agent.renewed', `agent:${agent.id}`, correlationId);
    return { certPem: issued.certPem, notAfter: issued.notAfter };
  }

  /** Révocation immédiate : la prochaine requête de l'agent est refusée ; les sources restent déclarées. */
  async revoke(id: string, a: Actor): Promise<AgentView> {
    const res = await this.db.agent.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
    if (res.count !== 1) {
      if (!(await this.db.agent.findUnique({ where: { id } }))) throw notFound();
      throw conflict('already_revoked', 'Cet agent est déjà révoqué.');
    }
    await this.record(a.ownerId, 'agent.revoked', `agent:${id}`, a.correlationId);
    return this.get(id);
  }

  /** Suppression : agent révoqué (ou jamais enrôlé) sans source associée. */
  async remove(id: string, a: Actor): Promise<void> {
    const row = await this.db.agent.findUnique({
      where: { id },
      include: { _count: { select: { sources: true } } },
    });
    if (!row) throw notFound();
    if (!row.revokedAt && row.enrolledAt)
      throw conflict('agent_active', 'Révoquez l’agent avant de le supprimer.');
    if (row._count.sources > 0)
      throw conflict('agent_in_use', 'Des sources utilisent encore cet agent.');
    await this.db.agent.delete({ where: { id } });
    await this.record(a.ownerId, 'agent.deleted', `agent:${id}`, a.correlationId);
  }
}
