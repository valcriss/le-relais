import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { AppError } from '../../../shared/errors.js';

/** Lectures (lot 6) et opérations de sauvegarde (lot 7, exécutées dans le répertoire de travail de l'agent). */
export type JobKind =
  | 'fs.list'
  | 'fs.read'
  | 'fs.thumb'
  | 'cmd.run'
  | 'fs.pack'
  | 'pack.build'
  | 'dest.put'
  | 'dest.verify'
  | 'dest.delete'
  | 'stage.read'
  | 'stage.clean';

/** Ordre transmis à l'agent : identifiant de ressource + chemin RELATIF, jamais de chemin du serveur cible. */
export interface Job {
  id: string;
  kind: JobKind;
  resourceId: string;
  path: string;
  /** En-tête Range brut (bytes=a-b), validé ; l'agent le résout contre la taille réelle. */
  range?: string;
  /** Arguments des opérations de sauvegarde (validés strictement par l'agent ; jamais de chemin du serveur cible). */
  args?: Record<string, unknown>;
  /** Échéance : l'agent refuse un ordre expiré (anti-rejeu tardif). */
  expiresAt: string;
}

export type JobSpec = Omit<Job, 'id' | 'expiresAt'>;

export type Outcome =
  { ok: true; meta: Record<string, unknown>; body: Readable } | { ok: false; code: string };

interface Pending {
  job: Job;
  agentId: string;
  resolve: (o: Outcome) => void;
  timer: NodeJS.Timeout;
}
interface Queue {
  pending: Job[];
  waiters: ((jobs: Job[]) => void)[];
}

export const MAX_JOBS_PER_AGENT = 16;
/** Délai de PRISE EN CHARGE d'un ordre par l'agent (l'agent refuse au-delà de 10 min) ; l'attente du résultat peut être bien plus longue. */
export const MAX_ORDER_LIFETIME_MS = 5 * 60_000;
const MAX_JOBS_PER_POLL = 4;

/**
 * File d'ordres vers les agents, EN MÉMOIRE (console monolithique, ADR 0001) : l'agent se connecte en sortie et
 * tire ses ordres (long-polling) ; le résultat est renvoyé en flux. Opérations de lecture seule uniquement : un
 * ordre perdu (redémarrage) n'a d'autre effet qu'un échec visible pour l'appelant.
 */
export class AgentBroker {
  private readonly queues = new Map<string, Queue>();
  private readonly inflight = new Map<string, Pending>();

  private queue(agentId: string): Queue {
    let q = this.queues.get(agentId);
    if (!q) this.queues.set(agentId, (q = { pending: [], waiters: [] }));
    return q;
  }

  private countFor(agentId: string): number {
    let n = 0;
    for (const p of this.inflight.values()) if (p.agentId === agentId) n += 1;
    return n;
  }

  /** Dépose un ordre et attend la réponse de l'agent (en-tête de résultat), `timeoutMs` au plus. */
  submit(
    agentId: string,
    spec: JobSpec,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Outcome> {
    if (this.countFor(agentId) >= MAX_JOBS_PER_AGENT) {
      throw new AppError(429, 'agent_busy', 'L’agent est occupé, réessayez dans un instant.');
    }
    const job: Job = {
      ...spec,
      id: randomUUID(),
      expiresAt: new Date(Date.now() + Math.min(timeoutMs, MAX_ORDER_LIFETIME_MS)).toISOString(),
    };
    const q = this.queue(agentId);
    return new Promise<Outcome>((resolve) => {
      const finish = (o: Outcome) => {
        const p = this.inflight.get(job.id);
        if (!p) return;
        clearTimeout(p.timer);
        this.inflight.delete(job.id);
        q.pending = q.pending.filter((j) => j.id !== job.id);
        resolve(o);
      };
      const timer = setTimeout(() => finish({ ok: false, code: 'timeout' }), timeoutMs);
      this.inflight.set(job.id, { job, agentId, resolve: finish, timer });
      signal?.addEventListener('abort', () => finish({ ok: false, code: 'aborted' }), {
        once: true,
      });
      const waiter = q.waiters.shift();
      if (waiter) waiter([job]);
      else q.pending.push(job);
    });
  }

  /** Long-polling : renvoie aussitôt les ordres en attente, sinon attend jusqu'à `waitMs` (ou la déconnexion). */
  poll(agentId: string, waitMs: number, signal?: AbortSignal): Promise<Job[]> {
    const q = this.queue(agentId);
    if (q.pending.length > 0) return Promise.resolve(q.pending.splice(0, MAX_JOBS_PER_POLL));
    return new Promise<Job[]>((resolve) => {
      const leave = () => {
        clearTimeout(timer);
        q.waiters = q.waiters.filter((w) => w !== waiter);
        resolve([]);
      };
      const timer = setTimeout(leave, waitMs);
      // Un agent déconnecté ne doit pas « avaler » un ordre : son attente est retirée de la file.
      signal?.addEventListener('abort', leave, { once: true });
      const waiter = (jobs: Job[]) => {
        clearTimeout(timer);
        resolve(jobs);
      };
      q.waiters.push(waiter);
    });
  }

  /** Résultat d'un ordre ; refusé s'il est inconnu, déjà traité ou destiné à un autre agent. */
  complete(agentId: string, jobId: string, outcome: Outcome): boolean {
    const p = this.inflight.get(jobId);
    if (!p || p.agentId !== agentId) return false;
    p.resolve(outcome);
    return true;
  }

  /** Révocation ou arrêt : tous les ordres de l'agent échouent et les longues attentes se terminent. */
  drop(agentId: string): void {
    for (const p of [...this.inflight.values()]) {
      if (p.agentId === agentId) p.resolve({ ok: false, code: 'agent_unavailable' });
    }
    const q = this.queues.get(agentId);
    if (q) {
      for (const w of q.waiters.splice(0)) w([]);
      q.pending = [];
    }
  }
}
