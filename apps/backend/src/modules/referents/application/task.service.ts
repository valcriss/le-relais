import type {
  DashboardView,
  TaskDefinitionInput,
  TaskDefinitionView,
  TaskDetail,
  TaskStatus,
  TaskView,
} from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { conflict, notFound, validation } from '../../../shared/errors.js';
import type { ActivationHook } from '../../continuity/application/ports.js';
import type { AccessService, Q, Subject } from '../../folders/application/access.service.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import { canMove, createsCycle, dueAt, satisfies } from '../domain/tasks.js';
import { type RefSession, auditActor } from './access.service.js';
import type { Actor } from './trusted.service.js';

export const TASK_LOCK = 4_203_004;
const MAX_COMPLEMENTARY_PER_FOLDER = 200;
const RANK = { critical: 0, high: 1, normal: 2, low: 3 } as const;
const OPEN: TaskStatus[] = ['TODO', 'IN_PROGRESS', 'WAITING', 'BLOCKED'];

interface Filters {
  folderId?: string;
  status?: TaskStatus;
  priority?: string;
  mine?: boolean;
}

/** Tâches préparées (administration), instances par activation, états, commentaires et dépendances. */
export class TaskService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  // --- Définitions (administrateur) ---
  private view(
    d: {
      id: string;
      folderId: string;
      title: string;
      description: string;
      position: number;
      priority: TaskDefinitionView['priority'];
      dueAfterDays: number | null;
      assigneeId: string | null;
      version: number;
    },
    prerequisiteIds: string[],
  ): TaskDefinitionView {
    return { ...d, prerequisiteIds };
  }

  async listDefinitions(folderId: string): Promise<TaskDefinitionView[]> {
    if (!(await this.db.folder.findUnique({ where: { id: folderId }, select: { id: true } })))
      throw notFound();
    const rows = await this.db.taskDefinition.findMany({
      where: { folderId },
      include: { needs: { select: { prerequisiteId: true } } },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => this.view(r, r.needs.map((n) => n.prerequisiteId).sort()));
  }

  private async checkRefs(q: Q, id: string, input: TaskDefinitionInput): Promise<void> {
    if (input.assigneeId) {
      if (!(await q.trustedUser.findUnique({ where: { id: input.assigneeId } })))
        throw validation('Le responsable désigné n’existe pas.');
    }
    if (input.prerequisiteIds) {
      const ids = [...new Set(input.prerequisiteIds)];
      if (ids.includes(id))
        throw conflict('task_cycle', 'Une tâche ne peut pas dépendre d’elle-même.');
      if ((await q.taskDefinition.count({ where: { id: { in: ids } } })) !== ids.length)
        throw validation('Un prérequis n’existe pas.');
      const edges = await q.taskDependency.findMany();
      if (createsCycle(edges, id, ids))
        throw conflict('task_cycle', 'Ces dépendances formeraient un cycle.');
    }
  }

  private async writeDeps(q: Q, id: string, prerequisiteIds: string[]): Promise<void> {
    await q.taskDependency.deleteMany({ where: { taskId: id } });
    await q.taskDependency.createMany({
      data: [...new Set(prerequisiteIds)].map((prerequisiteId) => ({ taskId: id, prerequisiteId })),
    });
  }

  async createDefinition(
    folderId: string,
    input: TaskDefinitionInput,
    a: Actor,
  ): Promise<TaskDefinitionView> {
    const id = await this.db.$transaction(async (q) => {
      await q.$executeRaw`SELECT pg_advisory_xact_lock(${TASK_LOCK})`;
      if (!(await q.folder.findUnique({ where: { id: folderId }, select: { id: true } })))
        throw notFound();
      await this.checkRefs(q, '', input);
      const last = await q.taskDefinition.aggregate({
        where: { folderId },
        _max: { position: true },
      });
      const row = await q.taskDefinition.create({
        data: {
          folderId,
          title: input.title.trim(),
          description: input.description ?? '',
          priority: input.priority ?? 'normal',
          dueAfterDays: input.dueAfterDays ?? null,
          assigneeId: input.assigneeId ?? null,
          position: (last._max.position ?? -1) + 1,
        },
      });
      // Un identifiant tout neuf ne peut pas déjà figurer dans un cycle : seules les références sont à vérifier.
      if (input.prerequisiteIds) await this.writeDeps(q, row.id, input.prerequisiteIds);
      return row.id;
    });
    await this.recordAdmin(a, 'task.definition_created', id);
    return this.definition(id);
  }

  private async definition(id: string): Promise<TaskDefinitionView> {
    const r = await this.db.taskDefinition.findUniqueOrThrow({
      where: { id },
      include: { needs: { select: { prerequisiteId: true } } },
    });
    return this.view(r, r.needs.map((n) => n.prerequisiteId).sort());
  }

  async updateDefinition(
    id: string,
    input: Partial<TaskDefinitionInput>,
    a: Actor,
  ): Promise<TaskDefinitionView> {
    await this.db.$transaction(async (q) => {
      await q.$executeRaw`SELECT pg_advisory_xact_lock(${TASK_LOCK})`;
      if (!(await q.taskDefinition.findUnique({ where: { id }, select: { id: true } })))
        throw notFound();
      await this.checkRefs(q, id, input as TaskDefinitionInput);
      await q.taskDefinition.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title.trim() } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.dueAfterDays !== undefined ? { dueAfterDays: input.dueAfterDays } : {}),
          ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
          version: { increment: 1 },
        },
      });
      if (input.prerequisiteIds) await this.writeDeps(q, id, input.prerequisiteIds);
    });
    await this.recordAdmin(a, 'task.definition_updated', id);
    return this.definition(id);
  }

  async deleteDefinition(id: string, a: Actor): Promise<void> {
    const res = await this.db.taskDefinition.deleteMany({ where: { id } });
    if (res.count !== 1) throw notFound();
    await this.recordAdmin(a, 'task.definition_deleted', id);
  }

  private recordAdmin(a: Actor, type: string, resource: string) {
    return this.audit.record({
      actor: a.ownerId,
      type,
      result: 'success',
      correlationId: a.correlationId,
      resource,
    });
  }

  // --- Activation : une instance par définition, historique des activations conservé ---
  hook(): ActivationHook {
    return { onActivated: (q, activationId, at) => this.instantiate(q, activationId, at) };
  }

  async instantiate(q: Q, activationId: string, activatedAt: Date): Promise<void> {
    const defs = await q.taskDefinition.findMany({
      orderBy: [{ folderId: 'asc' }, { position: 'asc' }, { id: 'asc' }],
    });
    await q.taskInstance.createMany({
      data: defs.map((d) => ({
        activationId,
        definitionId: d.id,
        folderId: d.folderId,
        title: d.title,
        description: d.description,
        position: d.position,
        priority: d.priority,
        dueAt: dueAt(activatedAt, d.dueAfterDays),
        assigneeId: d.assigneeId,
      })),
    });
  }

  // --- Lecture (filtrée par droits) ---
  private async visibleSet(subject: Subject): Promise<Set<string> | null> {
    return subject.kind === 'owner'
      ? null
      : new Set(await this.access.visibleFolderIds(subject.trustedUserId));
  }

  private async views(
    subject: Subject,
    activationId: string,
    rows: Awaited<ReturnType<TaskService['fetch']>>,
    visible: Set<string> | null,
  ): Promise<TaskView[]> {
    const defIds = rows.flatMap((r) => (r.definitionId ? [r.definitionId] : []));
    const deps = await this.db.taskDependency.findMany({ where: { taskId: { in: defIds } } });
    const prereqInstances = await this.db.taskInstance.findMany({
      where: {
        activationId,
        definitionId: { in: [...new Set(deps.map((d) => d.prerequisiteId))] },
      },
      select: { id: true, title: true, status: true, folderId: true, definitionId: true },
    });
    const assigneeIds = [...new Set(rows.flatMap((r) => (r.assigneeId ? [r.assigneeId] : [])))];
    const people = await this.db.trustedUser.findMany({
      where: { id: { in: assigneeIds } },
      select: { id: true, displayName: true, shareContact: true },
    });
    const me = subject.kind === 'trusted' ? subject.trustedUserId : null;
    return rows.map((r) => {
      const blockers = deps
        .filter((d) => d.taskId === r.definitionId)
        .flatMap((d) => prereqInstances.filter((p) => p.definitionId === d.prerequisiteId))
        .filter((p) => !satisfies(p.status));
      const shown = blockers.filter((b) => visible === null || visible.has(b.folderId));
      const person = people.find((p) => p.id === r.assigneeId);
      return {
        id: r.id,
        folderId: r.folderId,
        folderName: r.folder.name,
        title: r.title,
        description: r.description,
        priority: r.priority,
        status: r.status,
        dueAt: r.dueAt?.toISOString() ?? null,
        complementary: r.definitionId === null,
        assignedToMe: me !== null && r.assigneeId === me,
        assigneeName:
          person && (person.id === me || person.shareContact || subject.kind === 'owner')
            ? person.displayName
            : null,
        blockedBy: shown.map((b) => ({ id: b.id, title: b.title })),
        hiddenBlockers: blockers.length - shown.length,
      };
    });
  }

  private fetch(activationId: string, folderIds: string[] | null, f: Filters) {
    return this.db.taskInstance.findMany({
      where: {
        activationId,
        ...(folderIds ? { folderId: { in: folderIds } } : {}),
        ...(f.folderId ? { folderId: f.folderId } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.priority ? { priority: f.priority as 'low' } : {}),
      },
      include: { folder: { select: { name: true } } },
      orderBy: [{ folderId: 'asc' }, { position: 'asc' }, { id: 'asc' }],
      take: 1000,
    });
  }

  async list(subject: Subject, activationId: string, f: Filters = {}): Promise<TaskView[]> {
    const visible = await this.visibleSet(subject);
    if (f.folderId && visible && !visible.has(f.folderId)) return [];
    const rows = await this.fetch(activationId, visible ? [...visible] : null, f);
    const all = await this.views(subject, activationId, rows, visible);
    return f.mine ? all.filter((t) => t.assignedToMe) : all;
  }

  /** Dernière activation connue (vue administrateur) ; null s'il n'y en a jamais eu. */
  async latestActivationId(): Promise<string | null> {
    return (
      (
        await this.db.activation.findFirst({
          orderBy: { activatedAt: 'desc' },
          select: { id: true },
        })
      )?.id ?? null
    );
  }

  async get(subject: Subject, activationId: string, id: string): Promise<TaskDetail> {
    const row = await this.db.taskInstance.findFirst({ where: { id, activationId } });
    if (!row) throw notFound();
    await this.access.assertRead(subject, row.folderId);
    const visible = await this.visibleSet(subject);
    const [view] = await this.views(subject, activationId, await this.fetchOne(id), visible);
    const events = await this.db.taskEvent.findMany({
      where: { instanceId: id },
      orderBy: [{ at: 'asc' }, { id: 'asc' }],
    });
    return {
      ...view!,
      events: events.map((e) => ({
        at: e.at.toISOString(),
        actor: e.actorName,
        type: e.type,
        fromStatus: e.fromStatus,
        toStatus: e.toStatus,
        comment: e.comment,
      })),
    };
  }

  private fetchOne(id: string) {
    return this.db.taskInstance.findMany({
      where: { id },
      include: { folder: { select: { name: true } } },
    });
  }

  // --- Actions des personnes de confiance ---
  private async load(s: RefSession, id: string) {
    const row = await this.db.taskInstance.findFirst({
      where: { id, activationId: s.activationId },
    });
    if (!row) throw notFound();
    await this.access.assertRead({ kind: 'trusted', trustedUserId: s.trustedUserId }, row.folderId);
    return row;
  }

  private audited(s: RefSession, correlationId: string, type: string, resource: string) {
    return this.audit.record({
      actor: auditActor(s),
      type,
      result: 'success',
      correlationId,
      resource,
    });
  }

  async setStatus(
    s: RefSession,
    id: string,
    status: TaskStatus,
    correlationId: string,
  ): Promise<TaskDetail> {
    const row = await this.load(s, id);
    if (row.status !== status) {
      const prereqs = row.definitionId
        ? await this.db.taskInstance.findMany({
            where: {
              activationId: s.activationId,
              definition: { neededBy: { some: { taskId: row.definitionId } } },
            },
            select: { status: true },
          })
        : [];
      if (
        !canMove(
          status,
          prereqs.map((p) => p.status),
        )
      )
        throw conflict('blocked_by_dependency', 'Des tâches préalables ne sont pas terminées.');
      await this.db.$transaction([
        this.db.taskInstance.update({
          where: { id },
          data: { status, completedAt: status === 'DONE' ? this.clock.now() : null },
        }),
        this.db.taskEvent.create({
          data: {
            instanceId: id,
            at: this.clock.now(),
            actorKind: 'trusted',
            actorName: await this.name(s),
            type: 'status',
            fromStatus: row.status,
            toStatus: status,
          },
        }),
      ]);
      await this.audited(s, correlationId, 'task.status_changed', id);
    }
    return this.get({ kind: 'trusted', trustedUserId: s.trustedUserId }, s.activationId, id);
  }

  private async name(s: RefSession): Promise<string> {
    return (await this.db.trustedUser.findUniqueOrThrow({ where: { id: s.trustedUserId } }))
      .displayName;
  }

  async comment(
    s: RefSession,
    id: string,
    comment: string,
    correlationId: string,
  ): Promise<TaskDetail> {
    await this.load(s, id);
    await this.db.taskEvent.create({
      data: {
        instanceId: id,
        at: this.clock.now(),
        actorKind: 'trusted',
        actorName: await this.name(s),
        type: 'comment',
        comment: comment.trim(),
      },
    });
    await this.audited(s, correlationId, 'task.commented', id);
    return this.get({ kind: 'trusted', trustedUserId: s.trustedUserId }, s.activationId, id);
  }

  /** Tâche complémentaire dans un dossier autorisé ; les tâches d'origine restent immuables. */
  async createComplementary(
    s: RefSession,
    folderId: string,
    input: { title: string; description?: string; priority?: TaskView['priority'] },
    correlationId: string,
  ): Promise<TaskDetail> {
    await this.access.assertRead({ kind: 'trusted', trustedUserId: s.trustedUserId }, folderId);
    const count = await this.db.taskInstance.count({
      where: { activationId: s.activationId, folderId, definitionId: null },
    });
    if (count >= MAX_COMPLEMENTARY_PER_FOLDER)
      throw conflict('too_many_tasks', 'Trop de tâches complémentaires dans ce dossier.');
    const row = await this.db.taskInstance.create({
      data: {
        activationId: s.activationId,
        folderId,
        title: input.title.trim(),
        description: input.description ?? '',
        priority: input.priority ?? 'normal',
        createdByTrustedId: s.trustedUserId,
        events: {
          create: {
            at: this.clock.now(),
            actorKind: 'trusted',
            actorName: await this.name(s),
            type: 'created',
          },
        },
      },
    });
    await this.audited(s, correlationId, 'task.created', row.id);
    return this.get({ kind: 'trusted', trustedUserId: s.trustedUserId }, s.activationId, row.id);
  }

  // --- Tableau de bord ---
  async dashboard(
    s: RefSession,
  ): Promise<Pick<DashboardView, 'folders' | 'tasks' | 'mine' | 'progress' | 'priority'>> {
    const subject: Subject = { kind: 'trusted', trustedUserId: s.trustedUserId };
    const visible = await this.access.visibleFolderIds(s.trustedUserId);
    const tasks = await this.list(subject, s.activationId);
    const counts: Record<TaskStatus, number> = {
      TODO: 0,
      IN_PROGRESS: 0,
      WAITING: 0,
      BLOCKED: 0,
      DONE: 0,
      DROPPED: 0,
    };
    for (const t of tasks) counts[t.status] += 1;
    const relevant = tasks.length - counts.DROPPED;
    const open = tasks.filter((t) => OPEN.includes(t.status));
    const priority = open
      .filter((t) => t.priority === 'critical' || t.priority === 'high')
      .sort(
        (a, b) =>
          RANK[a.priority] - RANK[b.priority] ||
          (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9') ||
          a.id.localeCompare(b.id),
      )
      .slice(0, 10);
    return {
      folders: visible.length,
      tasks: counts,
      mine: open.filter((t) => t.assignedToMe).length,
      progress: relevant === 0 ? 0 : Math.round((100 * counts.DONE) / relevant),
      priority,
    };
  }
}
