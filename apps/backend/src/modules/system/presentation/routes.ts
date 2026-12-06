import {
  backupNameParam,
  backupProtectSchema,
  backupSettingsSchema,
  type BackupSettings,
} from '@relais/contracts';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../../../shared/errors.js';
import {
  type GuardDeps,
  authOf,
  originGuard,
  requireRecentAuth,
  requireSession,
} from '../../identity/presentation/guards.js';
import { BackupError, type BackupService } from '../application/backup.service.js';
import type { HealthService } from '../application/health.service.js';
import type { SystemService } from '../application/system.service.js';

export interface SystemRoutesDeps extends GuardDeps {
  system: SystemService;
  backups: BackupService;
  health: HealthService;
  backupDir: string;
  /** Jeton d'accès de /metrics ; absent = point d'accès désactivé (404). */
  metricsToken: string | undefined;
}

const nameParam = { params: backupNameParam } as const;
const actorOf = (req: FastifyRequest) => ({ ownerId: authOf(req).ownerId, correlationId: req.id });

/** Erreur de sauvegarde → réponse stable, sans détail interne. */
function toApp(e: unknown): unknown {
  if (!(e instanceof BackupError)) return e;
  const map: Record<string, [number, string]> = {
    not_found: [404, 'not_found'],
    busy: [409, 'backup_busy'],
  };
  const [status, code] = map[e.code] ?? [500, 'backup_error'];
  return new AppError(status, code, e.code === 'not_found' ? 'Sauvegarde introuvable.' : e.message);
}

async function wrap<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    throw toApp(e);
  }
}

/**
 * Supervision et sauvegardes (lot 8). Toutes les routes d'administration exigent une session complète et le
 * contrôle d'origine ; clé, création, téléchargement, suppression, maintenance et levée du mode sécurisé exigent
 * en plus une ré-authentification récente. Les sondes /health/live et /health/ready sont minimales et publiques ;
 * /metrics exige un jeton dédié.
 */
export function registerSystemRoutes(app: FastifyInstance, d: SystemRoutesDeps): void {
  const origin = originGuard(d);
  const asFull = requireSession(d, ['full']);
  const recent = requireRecentAuth(d);
  const write = [origin, asFull];
  const sensitive = [origin, asFull, recent];

  app.get('/health/live', async (_req, reply) =>
    reply.header('cache-control', 'no-store').send({ status: 'ok' }),
  );
  app.get('/health/ready', async (_req, reply) => {
    const ok = await d.health.ready();
    return reply
      .header('cache-control', 'no-store')
      .code(ok ? 200 : 503)
      .send({ status: ok ? 'ok' : 'unavailable' });
  });
  app.get('/metrics', async (req, reply) => {
    const expected = d.metricsToken;
    const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const a = Buffer.from(given);
    const b = Buffer.from(expected ?? '');
    if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
      return reply
        .code(404)
        .send({ code: 'not_found', message: 'Ressource introuvable.', correlationId: req.id });
    }
    return reply
      .header('content-type', 'text/plain; version=0.0.4')
      .header('cache-control', 'no-store')
      .send(await d.health.metrics());
  });

  app.get('/api/v1/system/status', { preHandler: asFull }, async (_req, reply) =>
    reply.header('cache-control', 'no-store').send(await d.health.status()),
  );
  app.post('/api/v1/system/maintenance/start', { preHandler: sensitive }, async (req, reply) => {
    await d.system.startMaintenance(actorOf(req));
    return reply.code(204).send();
  });
  app.post('/api/v1/system/maintenance/end', { preHandler: sensitive }, async (req, reply) => {
    await d.system.endMaintenance(actorOf(req));
    return reply.code(204).send();
  });
  app.post('/api/v1/system/safe-mode/release', { preHandler: sensitive }, async (req, reply) => {
    await d.system.releaseSafeMode(actorOf(req));
    return reply.code(204).send();
  });

  // ===== Sauvegardes =====
  app.get('/api/v1/backups', { preHandler: asFull }, async (_req, reply) =>
    reply.header('cache-control', 'no-store').send({ backups: await d.backups.list() }),
  );
  app.post('/api/v1/backups', { preHandler: sensitive }, async (req, reply) =>
    reply
      .code(201)
      .send(
        await wrap(async () =>
          d.backups.create('manual', await d.system.backupKey(), actorOf(req)),
        ),
      ),
  );
  app.put<{ Body: BackupSettings }>(
    '/api/v1/backups/settings',
    { schema: { body: backupSettingsSchema }, preHandler: write },
    async (req) => d.system.updateSettings(req.body, actorOf(req)),
  );
  app.post('/api/v1/backups/key', { preHandler: sensitive }, async (req, reply) =>
    reply.header('cache-control', 'no-store').send({ key: await d.system.exportKey(actorOf(req)) }),
  );
  app.post<{ Params: { name: string } }>(
    '/api/v1/backups/:name/verify',
    { schema: nameParam, preHandler: write },
    async (req) =>
      wrap(async () => d.backups.verify(req.params.name, await d.system.backupKey(), actorOf(req))),
  );
  app.patch<{ Params: { name: string }; Body: { protected: boolean } }>(
    '/api/v1/backups/:name',
    { schema: { ...nameParam, body: backupProtectSchema }, preHandler: write },
    async (req) =>
      wrap(() => d.backups.setProtected(req.params.name, req.body.protected, actorOf(req))),
  );
  app.delete<{ Params: { name: string } }>(
    '/api/v1/backups/:name',
    { schema: nameParam, preHandler: sensitive },
    async (req, reply) => {
      await wrap(() => d.backups.remove(req.params.name, actorOf(req)));
      return reply.code(204).send();
    },
  );
  // Copie du fichier chiffré : à conserver hors de ce serveur (le fichier est inutilisable sans la clé de sauvegarde).
  app.get<{ Params: { name: string } }>(
    '/api/v1/backups/:name/download',
    { schema: nameParam, preHandler: sensitive },
    async (req, reply) => {
      const view = (await wrap(() => d.backups.list())).find((b) => b.name === req.params.name);
      if (!view) throw toApp(new BackupError('not_found', ''));
      const path = join(d.backupDir, view.name);
      const { size } = await stat(path);
      reply
        .header('content-type', 'application/octet-stream')
        .header('content-disposition', 'attachment; filename="' + view.name + '"')
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff');
      // Sonde d'un octet de l'interface (ré-authentification avant le vrai téléchargement) : ni audit ni copie.
      if (req.headers.range === 'bytes=0-0') {
        return reply
          .code(206)
          .header('content-range', 'bytes 0-0/' + size)
          .header('content-length', 1)
          .send(createReadStream(path, { start: 0, end: 0 }));
      }
      await d.backups.recordDownload(view.name, actorOf(req));
      return reply.header('content-length', size).send(createReadStream(path));
    },
  );
}
