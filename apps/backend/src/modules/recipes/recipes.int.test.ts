import type {
  ArchiveKey,
  ArchiveView,
  DestinationView,
  EnrollmentCreated,
  FolderDetail,
  JobView,
  RecipeDefinition,
  RecipeView,
  ShareCreated,
} from '@relais/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAgent, type Listener, startAgentListener } from '../../../test/agents.js';
import {
  type Client,
  type FakeClock,
  type SeededOwner,
  db,
  loginFull,
  makeApp,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';
import { FakeOps } from '../../../test/ops.js';
import { OpError } from './application/agent-ops.js';
import { apiError } from './application/archive.service.js';

let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;
let listener: Listener;
let ops: FakeOps;
let agent: FakeAgent;
let agentId: string;
let folderId: string;
let dest1: DestinationView;
let dest2: DestinationView;

const RESOURCES = [
  { id: 'docs', kind: 'files', label: 'Documents', available: true },
  { id: 'coffre', kind: 'archives', label: 'Coffre local', available: true, freeBytes: 5000 },
  { id: 'miroir', kind: 'archives', label: 'Miroir', available: true },
  { id: 'dump-db', kind: 'command', label: 'Export PostgreSQL', available: true },
  {
    id: 'stop-app',
    kind: 'command',
    label: 'Arrêter l’application',
    available: true,
    disruptive: true,
  },
  { id: 'start-app', kind: 'command', label: 'Redémarrer l’application', available: true },
];

const json = <T>(r: { json: () => unknown }) => r.json() as T;

/** Les sessions expirent : après un grand saut d'horloge, on se reconnecte. */
async function relogin(): Promise<void> {
  admin = await loginFull(app, owner, clock);
}

async function beat(): Promise<void> {
  expect((await agent.heartbeat(RESOURCES)).status).toBe(200);
}

beforeEach(async () => {
  await resetDb();
  ops = new FakeOps();
  ({ app, clock } = await makeApp(undefined, {}, undefined, { ops }));
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
  listener = await startAgentListener(app);
  const created = json<EnrollmentCreated>(
    await admin.call('POST', '/api/v1/agents/enrollment', { name: 'NAS test' }),
  );
  agentId = created.agent.id;
  agent = await new FakeAgent(listener).prepare();
  expect((await agent.enroll(created.token)).status).toBe(201);
  await beat();
  folderId = json<FolderDetail>(
    await admin.call('POST', '/api/v1/folders', { template: 'generic', name: 'Serveur' }),
  ).id;
  dest1 = await destination('Coffre', 'coffre');
  dest2 = await destination('Miroir', 'miroir');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.recipesRuntime.recipes.idle();
  await listener.close();
});

async function destination(name: string, resourceId: string): Promise<DestinationView> {
  const res = await admin.call('POST', '/api/v1/destinations', { name, agentId, resourceId });
  expect(res.statusCode).toBe(201);
  return json<DestinationView>(res);
}

const def = (over: Partial<RecipeDefinition> = {}): RecipeDefinition => ({
  steps: [
    { kind: 'command', commandId: 'dump-db' },
    { kind: 'files', resourceId: 'docs', path: '', exclude: ['*.tmp'] },
  ],
  encrypt: false,
  destinationIds: [dest1.id],
  keepLast: 3,
  everyHours: null,
  allowSharing: true,
  ...over,
});

async function recipe(over: Partial<RecipeDefinition> = {}, name = 'Sauvegarde nocturne') {
  const res = await admin.call('POST', `/api/v1/folders/${folderId}/recipes`, {
    name,
    agentId,
    definition: def(over),
  });
  expect(res.statusCode, res.body).toBe(201);
  return json<RecipeView>(res);
}

const DISRUPTIVE: Partial<RecipeDefinition> = {
  steps: [
    { kind: 'command', commandId: 'stop-app', undoCommandId: 'start-app' },
    { kind: 'files', resourceId: 'docs', path: '', exclude: [] },
  ],
};

async function run(id: string): Promise<JobView> {
  const res = await admin.call('POST', `/api/v1/recipes/${id}/run`);
  expect(res.statusCode, res.body).toBe(202);
  return json<JobView>(res);
}

async function finished(jobId: string): Promise<JobView> {
  await app.recipesRuntime.recipes.idle();
  return json<JobView>(await admin.call('GET', `/api/v1/jobs/${jobId}`));
}

async function archivesOf(): Promise<ArchiveView[]> {
  return json<{ archives: ArchiveView[] }>(
    await admin.call('GET', `/api/v1/folders/${folderId}/archives`),
  ).archives;
}

describe('destinations', () => {
  it('liste, refuse une ressource non déclarée ou d’un autre type, et protège les destinations utilisées', async () => {
    const list = json<{ destinations: DestinationView[] }>(
      await admin.call('GET', '/api/v1/destinations'),
    ).destinations;
    expect(list.map((d) => d.name)).toEqual(['Coffre', 'Miroir']);
    expect(list[0]).toMatchObject({
      agentName: 'NAS test',
      resourceLabel: 'Coffre local',
      available: true,
    });
    for (const resourceId of ['docs', 'nulle-part', 'dump-db']) {
      const r = await admin.call('POST', '/api/v1/destinations', {
        name: 'X',
        agentId,
        resourceId,
      });
      expect(r.statusCode).toBe(422);
    }
    expect(
      (
        await admin.call('POST', '/api/v1/destinations', {
          name: 'X',
          agentId: 'inconnu',
          resourceId: 'coffre',
        })
      ).statusCode,
    ).toBe(422);
    await recipe();
    const used = await admin.call('DELETE', `/api/v1/destinations/${dest1.id}`);
    expect(used.statusCode).toBe(409);
    expect((await admin.call('DELETE', `/api/v1/destinations/${dest2.id}`)).statusCode).toBe(204);
    expect((await admin.call('DELETE', `/api/v1/destinations/${dest2.id}`)).statusCode).toBe(404);
  });
});

describe('recettes', () => {
  it('crée, versionne, planifie et supprime une recette ; audit à chaque changement', async () => {
    const r = await recipe({ everyHours: 24 });
    expect(r).toMatchObject({ version: 1, disruptive: false, agentName: 'NAS test' });
    expect(new Date(r.nextRunAt!).getTime() - clock.now().getTime()).toBe(24 * 3_600_000);
    const upd = await admin.call('PUT', `/api/v1/recipes/${r.id}`, {
      name: 'Renommée',
      definition: def({ encrypt: true, everyHours: null }),
    });
    expect(upd.statusCode).toBe(200);
    expect(json<RecipeView>(upd)).toMatchObject({ version: 2, name: 'Renommée', nextRunAt: null });
    expect(await db.recipeVersion.count({ where: { recipeId: r.id } })).toBe(2);
    expect(
      json<{ recipes: RecipeView[] }>(
        await admin.call('GET', `/api/v1/folders/${folderId}/recipes`),
      ).recipes,
    ).toHaveLength(1);
    expect((await admin.call('GET', `/api/v1/recipes/${r.id}`)).statusCode).toBe(200);
    expect((await admin.call('GET', '/api/v1/recipes/inconnue')).statusCode).toBe(404);
    expect((await admin.call('DELETE', `/api/v1/recipes/${r.id}`)).statusCode).toBe(204);
    expect((await admin.call('DELETE', `/api/v1/recipes/${r.id}`)).statusCode).toBe(404);
    const types = (await db.auditEvent.findMany()).map((e) => e.type);
    expect(types).toEqual(
      expect.arrayContaining(['recipe.created', 'recipe.updated', 'recipe.deleted']),
    );
  });

  it('refuse toute définition qui sort de l’inventaire déclaré par l’agent', async () => {
    const bad = async (over: Partial<RecipeDefinition>, expected = 422) => {
      const res = await admin.call('POST', `/api/v1/folders/${folderId}/recipes`, {
        name: 'X',
        agentId,
        definition: def(over),
      });
      expect(res.statusCode, JSON.stringify(over)).toBe(expected);
    };
    await bad({ steps: [{ kind: 'files', resourceId: 'inconnue', path: '', exclude: [] }] });
    await bad({ steps: [{ kind: 'files', resourceId: 'coffre', path: '', exclude: [] }] });
    await bad({ steps: [{ kind: 'files', resourceId: 'docs', path: '../etc', exclude: [] }] });
    await bad({ steps: [{ kind: 'files', resourceId: 'docs', path: '', exclude: ['../x'] }] });
    await bad({ steps: [{ kind: 'command', commandId: 'rm-rf' }] });
    await bad({ steps: [{ kind: 'command', commandId: 'docs' }] });
    await bad({ steps: [{ kind: 'command', commandId: 'stop-app' }] });
    await bad({ steps: [{ kind: 'command', commandId: 'stop-app', undoCommandId: 'docs' }] });
    await bad({ steps: [{ kind: 'command', commandId: 'dump-db', undoCommandId: 'start-app' }] });
    await bad({ destinationIds: ['inconnue'] });
    await bad({ destinationIds: [] });
    await bad({ keepLast: 0 });
    await bad({ everyHours: 0 });
    // Une recette perturbante ne se planifie jamais.
    await bad({ ...DISRUPTIVE, everyHours: 6 });
    // Champ inconnu : refusé, pas ignoré.
    const extra = await admin.call('POST', `/api/v1/folders/${folderId}/recipes`, {
      name: 'X',
      agentId,
      definition: { ...def(), shell: 'rm -rf /' },
    });
    expect(extra.statusCode).toBe(422);
    // Dossier ou agent inexistant.
    expect(
      (
        await admin.call('POST', '/api/v1/folders/inconnu/recipes', {
          name: 'X',
          agentId,
          definition: def(),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await admin.call('POST', `/api/v1/folders/${folderId}/recipes`, {
          name: 'X',
          agentId: 'nul',
          definition: def(),
        })
      ).statusCode,
    ).toBe(422);
  });

  it('refuse une destination rattachée à un autre agent', async () => {
    const created = json<EnrollmentCreated>(
      await admin.call('POST', '/api/v1/agents/enrollment', { name: 'Autre' }),
    );
    const other = await new FakeAgent(listener).prepare();
    await other.enroll(created.token);
    await other.heartbeat([RESOURCES[1]!]);
    const res = await admin.call('POST', '/api/v1/destinations', {
      name: 'Autre coffre',
      agentId: created.agent.id,
      resourceId: 'coffre',
    });
    const foreign = json<DestinationView>(res);
    const bad = await admin.call('POST', `/api/v1/folders/${folderId}/recipes`, {
      name: 'X',
      agentId,
      definition: def({ destinationIds: [foreign.id] }),
    });
    expect(bad.statusCode).toBe(422);
  });

  it('refuse la suppression d’une recette qui a des archives ou une exécution en cours', async () => {
    const r = await recipe();
    const gate = ops.hold('build');
    const job = await run(r.id);
    await gate;
    expect((await admin.call('DELETE', `/api/v1/recipes/${r.id}`)).statusCode).toBe(409);
    ops.release('build');
    expect((await finished(job.id)).status).toBe('SUCCEEDED');
    const del = await admin.call('DELETE', `/api/v1/recipes/${r.id}`);
    expect(del.statusCode).toBe(409);
    expect(json<{ code: string }>(del).code).toBe('recipe_has_archives');
  });
});

describe('exécution', () => {
  it('produit, dépose et vérifie une archive ; état persisté, ordre des étapes, audit', async () => {
    const r = await recipe({ destinationIds: [dest1.id, dest2.id] });
    const started = await run(r.id);
    expect(started).toMatchObject({ trigger: 'manual', recipeVersion: 1 });
    expect(['QUEUED', 'RUNNING']).toContain(started.status);
    expect(started.steps.map((s) => s.kind)).toEqual([
      'command',
      'files',
      'package',
      'deposit',
      'deposit',
    ]);
    const job = await finished(started.id);
    expect(job.status).toBe('SUCCEEDED');
    expect(job.steps.every((s) => s.status === 'OK')).toBe(true);
    expect(job.finishedAt).not.toBeNull();
    expect(ops.calls).toEqual([
      'cmd:dump-db',
      'pack:docs:',
      'build',
      'put:coffre',
      'verify:coffre',
      'put:miroir',
      'verify:miroir',
      'clean',
    ]);
    const [a] = await archivesOf();
    expect(a).toMatchObject({
      encrypted: false,
      protected: false,
      sharingAllowed: true,
      recipeName: r.name,
    });
    expect(a!.name).toMatch(/^sauvegarde-nocturne-\d{8}T\d{6}Z-[a-f0-9]{6}\.tar\.gz$/);
    expect(a!.copies.map((c) => [c.destinationName, c.status])).toEqual([
      ['Coffre', 'OK'],
      ['Miroir', 'OK'],
    ]);
    // Le manifeste ne contient ni chemin du serveur ni secret.
    const built = ops.built[0]!;
    expect(built.entries.map((e) => e.name)).toEqual([
      'commands/1-dump-db.out',
      'files/2-docs.tar.gz',
    ]);
    expect(JSON.stringify(built.manifest)).not.toMatch(/\/etc|password|secret/i);
    expect(json<JobView>(await admin.call('GET', `/api/v1/jobs/${job.id}`)).archiveId).toBe(a!.id);
    const jobs = json<{ jobs: JobView[] }>(
      await admin.call('GET', `/api/v1/recipes/${r.id}/jobs`),
    ).jobs;
    expect(jobs.map((j) => j.id)).toEqual([job.id]);
    const types = (await db.auditEvent.findMany()).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['job.started', 'job.finished']));
    expect((await admin.call('GET', '/api/v1/recipes/inconnue/jobs')).statusCode).toBe(404);
    expect((await admin.call('GET', '/api/v1/jobs/inconnue')).statusCode).toBe(404);
    expect((await db.recipe.findUniqueOrThrow({ where: { id: r.id } })).lastRunAt).not.toBeNull();
  });

  it('chiffre avec une clé propre à l’archive, scellée en base, exportable sur ré-authentification', async () => {
    const r = await recipe({ encrypt: true });
    const job = await finished((await run(r.id)).id);
    expect(job.status).toBe('SUCCEEDED');
    const [a] = await archivesOf();
    expect(a).toMatchObject({ encrypted: true });
    expect(a!.name.endsWith('.tar.gz.enc')).toBe(true);
    const row = await db.archive.findUniqueOrThrow({ where: { id: a!.id } });
    const sent = ops.built[0]!.key!;
    expect(Buffer.from(sent, 'base64')).toHaveLength(32);
    expect(row.keySealed).not.toContain(sent);
    const key = await admin.call('POST', `/api/v1/archives/${a!.id}/key`);
    expect(key.statusCode).toBe(200);
    expect(json<ArchiveKey>(key).key).toBe(sent);
    expect(key.headers['cache-control']).toContain('no-store');
    expect(JSON.stringify(await db.auditEvent.findMany())).not.toContain(sent);
    expect((await db.auditEvent.findMany()).map((e) => e.type)).toContain('archive.key_exported');
    clock.advance(20 * 60_000);
    const stale = await admin.call('POST', `/api/v1/archives/${a!.id}/key`);
    expect(stale.statusCode).toBe(403);
    expect(json<{ code: string }>(stale).code).toBe('reauth_required');
  });

  it('une archive non chiffrée n’a pas de clé', async () => {
    const r = await recipe();
    await finished((await run(r.id)).id);
    const [a] = await archivesOf();
    const res = await admin.call('POST', `/api/v1/archives/${a!.id}/key`);
    expect(res.statusCode).toBe(409);
    expect((await admin.call('POST', '/api/v1/archives/inconnue/key')).statusCode).toBe(404);
  });

  it('commande en échec : étape en échec, rien n’est déposé, nettoyage toujours fait', async () => {
    const r = await recipe();
    ops.exit.set('dump-db', 2);
    const job = await finished((await run(r.id)).id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'command_failed' });
    expect(job.steps.map((s) => s.status)).toEqual(['FAILED', 'SKIPPED', 'SKIPPED', 'SKIPPED']);
    expect(job.steps[0]!.detail).toMatchObject({ exitCode: 2, stderrTail: 'erreur de test' });
    expect(ops.calls.at(-1)).toBe('clean');
    expect(await archivesOf()).toHaveLength(0);
    expect(ops.dests.size).toBe(0);
  });

  it('un échec de l’agent est conservé avec son code stable', async () => {
    const r = await recipe();
    ops.fail.set('pack', new OpError('disk_full'));
    const job = await finished((await run(r.id)).id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'disk_full' });
    expect(job.steps[1]).toMatchObject({ status: 'FAILED', detail: { code: 'disk_full' } });
  });

  it('commande perturbante : arrêt, sauvegarde puis rétablissement, même après un échec', async () => {
    const r = await recipe(DISRUPTIVE);
    expect(r.disruptive).toBe(true);
    const ok = await finished((await run(r.id)).id);
    expect(ok.status).toBe('SUCCEEDED');
    expect(ops.calls.slice(0, 4)).toEqual(['cmd:stop-app', 'pack:docs:', 'build', 'put:coffre']);
    expect(ops.calls.filter((c) => c === 'cmd:start-app')).toHaveLength(1);
    expect(ok.steps.at(-1)).toMatchObject({ kind: 'undo', status: 'OK' });
    ops.calls.length = 0;
    ops.fail.set('pack', new OpError('timeout'));
    const bad = await finished((await run(r.id)).id);
    expect(bad).toMatchObject({ status: 'FAILED', errorCode: 'timeout' });
    expect(ops.calls).toEqual(['cmd:stop-app', 'pack:docs:', 'cmd:start-app', 'clean']);
  });

  it('un arrêt qui échoue est tout de même rétabli', async () => {
    const r = await recipe(DISRUPTIVE);
    ops.exit.set('stop-app', 1);
    const job = await finished((await run(r.id)).id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'command_failed' });
    expect(ops.calls).toEqual(['cmd:stop-app', 'cmd:start-app', 'clean']);
  });

  it('un rétablissement en échec rend l’exécution en échec et alerte par l’audit', async () => {
    const r = await recipe(DISRUPTIVE);
    ops.fail.set('cmd:start-app', new OpError('timeout'));
    const job = await finished((await run(r.id)).id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'undo_failed' });
    expect(job.steps.at(-1)).toMatchObject({ kind: 'undo', status: 'FAILED' });
    expect(ops.calls.at(-1)).toBe('clean');
    const ev = await db.auditEvent.findFirstOrThrow({ where: { type: 'job.undo_failed' } });
    expect(ev.result).toBe('failure');
  });

  it('un rétablissement qui rend un code de sortie non nul est aussi un échec', async () => {
    const r = await recipe(DISRUPTIVE);
    ops.exit.set('start-app', 4);
    const job = await finished((await run(r.id)).id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'undo_failed' });
  });

  it('annulation coopérative : les étapes restantes sont ignorées, le rétablissement et le nettoyage ont lieu', async () => {
    const r = await recipe(DISRUPTIVE);
    const reached = ops.hold('pack:docs:');
    const started = await run(r.id);
    await reached;
    const cancel = await admin.call('POST', `/api/v1/jobs/${started.id}/cancel`);
    expect(cancel.statusCode).toBe(200);
    expect(json<JobView>(cancel).cancelRequested).toBe(true);
    ops.release('pack:docs:');
    const job = await finished(started.id);
    expect(job.status).toBe('CANCELED');
    expect(job.errorCode).toBeNull();
    expect(ops.calls).toEqual(['cmd:stop-app', 'pack:docs:', 'cmd:start-app', 'clean']);
    expect(job.steps.map((s) => s.status)).toContain('SKIPPED');
    expect(await archivesOf()).toHaveLength(0);
    expect((await admin.call('POST', `/api/v1/jobs/${started.id}/cancel`)).statusCode).toBe(409);
    expect((await admin.call('POST', '/api/v1/jobs/inconnue/cancel')).statusCode).toBe(404);
  });

  it('une annulation après l’assemblage ne laisse aucune archive sans copie', async () => {
    const r = await recipe();
    const reached = ops.hold('build');
    const started = await run(r.id);
    await reached;
    await admin.call('POST', `/api/v1/jobs/${started.id}/cancel`);
    ops.release('build');
    expect((await finished(started.id)).status).toBe('CANCELED');
    expect(await db.archive.count()).toBe(0);
  });

  it('dépôt partiel : l’archive est conservée avec les copies valides, l’exécution est en échec', async () => {
    const r = await recipe({ destinationIds: [dest1.id, dest2.id] });
    ops.fail.set('put:miroir', new OpError('disk_full'));
    const job = await finished((await run(r.id)).id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'deposit_failed' });
    const [a] = await archivesOf();
    expect(a!.copies).toHaveLength(1);
    expect(a!.copies[0]).toMatchObject({ destinationName: 'Coffre', status: 'OK' });
  });

  it('aucun dépôt réussi : aucune archive n’est présentée', async () => {
    const r = await recipe();
    ops.fail.set('put:coffre', new OpError('resource_unavailable'));
    const job = await finished((await run(r.id)).id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'deposit_failed' });
    expect(await archivesOf()).toHaveLength(0);
  });

  it('une copie dont l’empreinte relue diffère est un échec d’intégrité', async () => {
    const r = await recipe();
    ops.fail.set('verify:coffre', new OpError('integrity_failed'));
    const job = await finished((await run(r.id)).id);
    expect(job.status).toBe('FAILED');
    expect(await archivesOf()).toHaveLength(0);
  });

  it('une destination supprimée entre-temps fait échouer l’exécution avant tout travail', async () => {
    const r = await recipe();
    await db.recipe.update({ where: { id: r.id }, data: {} });
    const ver = await db.recipeVersion.findUniqueOrThrow({
      where: { recipeId_version: { recipeId: r.id, version: 1 } },
    });
    await db.recipeVersion.update({
      where: { recipeId_version: { recipeId: r.id, version: 1 } },
      data: {
        definition: { ...(ver.definition as object), destinationIds: [dest1.id, 'fantome'] },
      },
    });
    const job = await finished((await run(r.id)).id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'destination_missing' });
    expect(ops.calls).toEqual(['clean']);
  });

  it('une seule exécution à la fois par agent ; agent indisponible refusé', async () => {
    const r = await recipe();
    const reached = ops.hold('build');
    const first = await run(r.id);
    await reached;
    const second = await admin.call('POST', `/api/v1/recipes/${r.id}/run`);
    expect(second.statusCode).toBe(409);
    expect(json<{ code: string }>(second).code).toBe('agent_busy');
    ops.release('build');
    await finished(first.id);
    clock.advance(120_000);
    const offline = await admin.call('POST', `/api/v1/recipes/${r.id}/run`);
    expect(offline.statusCode).toBe(503);
    expect((await admin.call('POST', '/api/v1/recipes/inconnue/run')).statusCode).toBe(404);
    await beat();
    expect((await admin.call('POST', `/api/v1/recipes/${r.id}/run`)).statusCode).toBe(202);
  });
});

describe('rétention', () => {
  it('supprime les plus anciennes archives non protégées au-delà de keepLast', async () => {
    const r = await recipe({ keepLast: 2 });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      clock.advance(60_000);
      await beat();
      const job = await finished((await run(r.id)).id);
      ids.push(job.archiveId ?? '');
      if (i === 0) {
        const p = await admin.call('PATCH', `/api/v1/archives/${job.archiveId}`, {
          protected: true,
        });
        expect(json<ArchiveView>(p).protected).toBe(true);
      }
    }
    // Protégée : conservée. Récentes : 2 conservées. Soit 3 au total sur 3 → rien à supprimer.
    expect(await archivesOf()).toHaveLength(3);
    clock.advance(60_000);
    await beat();
    await finished((await run(r.id)).id);
    const left = (await archivesOf()).map((a) => a.id);
    expect(left).toHaveLength(3);
    expect(left).toContain(ids[0]); // protégée
    expect(left).not.toContain(ids[1]);
    expect(ops.calls.filter((c) => c === 'remove:coffre')).toHaveLength(1);
    expect((await db.auditEvent.findMany()).map((e) => e.type)).toContain('archive.expired');
  });

  it('est suspendue pendant un plan de continuité actif', async () => {
    const r = await recipe({ keepLast: 1 });
    await finished((await run(r.id)).id);
    await db.continuitySettings.upsert({
      where: { id: 1 },
      create: {
        id: 1,
        cycleId: 'c1',
        lastConfirmationAt: clock.now(),
        state: 'CONTINUITY_ACTIVE',
      },
      update: { state: 'CONTINUITY_ACTIVE' },
    });
    clock.advance(60_000);
    await beat();
    await finished((await run(r.id)).id);
    expect(await archivesOf()).toHaveLength(2);
    expect(ops.calls).not.toContain('remove:coffre');
    expect((await db.auditEvent.findMany()).map((e) => e.type)).toContain('retention.suspended');
  });

  it('conserve l’archive si une suppression de copie échoue (nouvel essai ensuite)', async () => {
    const r = await recipe({ keepLast: 1 });
    await finished((await run(r.id)).id);
    ops.fail.set('remove:coffre', new OpError('timeout'));
    clock.advance(60_000);
    await beat();
    await finished((await run(r.id)).id);
    expect(await archivesOf()).toHaveLength(2);
    ops.fail.clear();
    clock.advance(60_000);
    await beat();
    await finished((await run(r.id)).id);
    expect(await archivesOf()).toHaveLength(1);
  });
});

describe('archives', () => {
  async function oneArchive(over: Partial<RecipeDefinition> = {}) {
    const r = await recipe(over);
    await finished((await run(r.id)).id);
    return (await archivesOf())[0]!;
  }

  it('vérifie l’intégrité des copies : conforme, corrompue, absente, injoignable', async () => {
    const a = await oneArchive({ destinationIds: [dest1.id, dest2.id] });
    const ok = json<ArchiveView>(await admin.call('POST', `/api/v1/archives/${a.id}/verify`));
    expect(ok.copies.map((c) => c.status)).toEqual(['OK', 'OK']);
    ops.dests.set(`coffre/${a.name}`, 'f'.repeat(64));
    ops.dests.delete(`miroir/${a.name}`);
    const bad = json<ArchiveView>(await admin.call('POST', `/api/v1/archives/${a.id}/verify`));
    expect(bad.copies.map((c) => c.status)).toEqual(['CORRUPT', 'MISSING']);
    ops.fail.set('verify:coffre', new OpError('timeout'));
    ops.fail.set('verify:miroir', new OpError('timeout'));
    const unreachable = json<ArchiveView>(
      await admin.call('POST', `/api/v1/archives/${a.id}/verify`),
    );
    expect(unreachable.copies.map((c) => c.status)).toEqual(['UNREACHABLE', 'UNREACHABLE']);
    ops.fail.clear();
    clock.advance(120_000);
    const offline = json<ArchiveView>(await admin.call('POST', `/api/v1/archives/${a.id}/verify`));
    expect(offline.copies[0]!.status).toBe('UNREACHABLE');
    expect((await admin.call('POST', '/api/v1/archives/inconnue/verify')).statusCode).toBe(404);
    expect(
      (await db.auditEvent.findMany({ where: { type: 'archive.verified' } })).length,
    ).toBeGreaterThan(3);
  });

  it('contrôle périodiquement les copies non vérifiées depuis 24 h', async () => {
    const a = await oneArchive();
    expect(await app.recipesRuntime.archives.verifyDue()).toBe(0);
    clock.advance(25 * 3_600_000);
    await beat();
    await relogin();
    ops.dests.delete(`coffre/${a.name}`);
    expect(await app.recipesRuntime.archives.verifyDue()).toBe(1);
    expect((await archivesOf())[0]!.copies[0]!.status).toBe('MISSING');
  });

  it('supprime une archive de toutes ses destinations, sauf si elle est protégée', async () => {
    const a = await oneArchive();
    await admin.call('PATCH', `/api/v1/archives/${a.id}`, { protected: true });
    const refused = await admin.call('DELETE', `/api/v1/archives/${a.id}`);
    expect(refused.statusCode).toBe(409);
    expect(json<{ code: string }>(refused).code).toBe('archive_protected');
    await admin.call('PATCH', `/api/v1/archives/${a.id}`, { protected: false });
    ops.fail.set('remove:coffre', new OpError('timeout'));
    expect((await admin.call('DELETE', `/api/v1/archives/${a.id}`)).statusCode).toBe(504);
    expect(await archivesOf()).toHaveLength(1);
    ops.fail.clear();
    clock.advance(120_000);
    expect((await admin.call('DELETE', `/api/v1/archives/${a.id}`)).statusCode).toBe(503);
    await beat();
    expect((await admin.call('DELETE', `/api/v1/archives/${a.id}`)).statusCode).toBe(204);
    expect(ops.dests.size).toBe(0);
    expect((await admin.call('DELETE', `/api/v1/archives/${a.id}`)).statusCode).toBe(404);
    expect(
      (await admin.call('PATCH', '/api/v1/archives/inconnue', { protected: true })).statusCode,
    ).toBe(404);
    expect((await admin.call('GET', '/api/v1/archives/inconnue')).statusCode).toBe(404);
  });

  it('télécharge une copie en pièce jointe, avec reprise partielle, sur ré-authentification', async () => {
    const a = await oneArchive();
    const full = await admin.call('GET', `/api/v1/archives/${a.id}/download`);
    expect(full.statusCode).toBe(200);
    expect(full.headers).toMatchObject({
      'content-type': 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    });
    expect(String(full.headers['content-disposition'])).toContain('attachment');
    expect(full.rawPayload).toHaveLength(1000);
    const part = await admin.call('GET', `/api/v1/archives/${a.id}/download`, undefined, {
      range: 'bytes=10-19',
    });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 10-19/1000');
    expect(part.rawPayload).toHaveLength(10);
    expect(
      (
        await admin.call('GET', `/api/v1/archives/${a.id}/download`, undefined, {
          range: 'octets=1',
        })
      ).statusCode,
    ).toBe(416);
    expect(
      (await admin.call('GET', `/api/v1/archives/${a.id}/download?copy=autre`)).statusCode,
    ).toBe(409);
    expect((await admin.call('GET', '/api/v1/archives/inconnue/download')).statusCode).toBe(404);
    ops.fail.set('open:coffre', new OpError('not_found'));
    expect((await admin.call('GET', `/api/v1/archives/${a.id}/download`)).statusCode).toBe(404);
    ops.fail.set('open:coffre', new OpError('mystere'));
    expect((await admin.call('GET', `/api/v1/archives/${a.id}/download`)).statusCode).toBe(502);
    ops.fail.clear();
    // Début de téléchargement tracé une seule fois (pas les reprises).
    expect(await db.auditEvent.count({ where: { type: 'archive.downloaded' } })).toBe(1);
    clock.advance(120_000);
    expect((await admin.call('GET', `/api/v1/archives/${a.id}/download`)).statusCode).toBe(503);
    await beat();
    clock.advance(20 * 60_000);
    await beat();
    const stale = await admin.call('GET', `/api/v1/archives/${a.id}/download`);
    expect(json<{ code: string }>(stale).code).toBe('reauth_required');
  });
});

describe('partage par lien temporaire', () => {
  async function shared(body = { ttlHours: 2, maxDownloads: 2 }) {
    const r = await recipe();
    await finished((await run(r.id)).id);
    const a = (await archivesOf())[0]!;
    const res = await admin.call('POST', `/api/v1/archives/${a.id}/shares`, body);
    expect(res.statusCode, res.body).toBe(201);
    const created = json<ShareCreated>(res);
    const token = created.url.split('/share/')[1]!.split('/')[0]!;
    return { a, created, token };
  }
  const anon = (url: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url, headers });

  it('ne conserve que l’empreinte du jeton et sert l’archive dans la limite de durée et de quota', async () => {
    const { a, created, token } = await shared();
    expect(created.url).toMatch(/\/api\/v1\/share\/[A-Za-z0-9_-]{40,}\/download$/);
    const row = await db.shareLink.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.tokenHash).not.toContain(token);
    expect(JSON.stringify(await db.auditEvent.findMany())).not.toContain(token);
    const info = await anon(`/api/v1/share/${token}`);
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({ name: a.name, encrypted: false });
    expect(info.headers['cache-control']).toContain('no-store');
    const d1 = await anon(`/api/v1/share/${token}/download`);
    expect(d1.statusCode).toBe(200);
    expect(String(d1.headers['content-disposition'])).toContain('attachment');
    // Une reprise partielle ne consomme pas le quota.
    const resume = await anon(`/api/v1/share/${token}/download`, { range: 'bytes=500-' });
    expect(resume.statusCode).toBe(206);
    expect((await anon(`/api/v1/share/${token}/download`)).statusCode).toBe(200);
    expect((await anon(`/api/v1/share/${token}/download`)).statusCode).toBe(404);
    expect((await anon(`/api/v1/share/${token}`)).statusCode).toBe(404);
    const views = json<{ shares: { downloads: number }[] }>(
      await admin.call('GET', `/api/v1/archives/${a.id}/shares`),
    );
    expect(views.shares[0]!.downloads).toBe(2);
    expect(await db.auditEvent.count({ where: { type: 'share.downloaded' } })).toBe(2);
  });

  it('expire, se révoque, et répond de façon indistincte à un jeton inconnu', async () => {
    const { created, token } = await shared();
    expect((await anon(`/api/v1/share/${'a'.repeat(43)}`)).statusCode).toBe(404);
    expect((await anon('/api/v1/share/court')).statusCode).toBe(422);
    clock.advance(3 * 3_600_000);
    expect((await anon(`/api/v1/share/${token}/download`)).statusCode).toBe(404);
    await relogin();
    await beat();
    const second = await shared();
    expect((await admin.call('DELETE', `/api/v1/shares/${second.created.id}`)).statusCode).toBe(
      204,
    );
    expect((await anon(`/api/v1/share/${second.token}/download`)).statusCode).toBe(404);
    expect((await admin.call('DELETE', `/api/v1/shares/${second.created.id}`)).statusCode).toBe(
      404,
    );
    expect(created.id).not.toBe(second.created.id);
  });

  it('un téléchargement non servi ne consomme pas le quota ; verrouillage d’urgence = aucune réponse', async () => {
    const { token } = await shared({ ttlHours: 1, maxDownloads: 1 });
    ops.fail.set('open:coffre', new OpError('timeout'));
    expect((await anon(`/api/v1/share/${token}/download`)).statusCode).toBe(504);
    // Une reprise partielle qui échoue ne touche pas non plus au compteur.
    expect((await anon(`/api/v1/share/${token}/download`, { range: 'bytes=5-' })).statusCode).toBe(
      504,
    );
    ops.fail.clear();
    await db.owner.updateMany({ data: { lockdownAt: clock.now() } });
    expect((await anon(`/api/v1/share/${token}/download`)).statusCode).toBe(404);
    await db.owner.updateMany({ data: { lockdownAt: null } });
    expect((await anon(`/api/v1/share/${token}/download`)).statusCode).toBe(200);
  });

  it('refuse le partage si la recette ne l’autorise pas ou sans copie valide ; ré-authentification requise', async () => {
    const r = await recipe({ allowSharing: false }, 'Privée');
    await finished((await run(r.id)).id);
    const a = (await archivesOf())[0]!;
    const body = { ttlHours: 1, maxDownloads: 1 };
    const refused = await admin.call('POST', `/api/v1/archives/${a.id}/shares`, body);
    expect(refused.statusCode).toBe(409);
    expect(json<{ code: string }>(refused).code).toBe('sharing_disabled');
    const ok = await shared();
    await db.archiveCopy.updateMany({ where: { archiveId: ok.a.id }, data: { status: 'MISSING' } });
    expect((await admin.call('POST', `/api/v1/archives/${ok.a.id}/shares`, body)).statusCode).toBe(
      409,
    );
    expect(
      (
        await admin.call('POST', `/api/v1/archives/${ok.a.id}/shares`, {
          ttlHours: 500,
          maxDownloads: 1,
        })
      ).statusCode,
    ).toBe(422);
    expect((await admin.call('POST', '/api/v1/archives/inconnue/shares', body)).statusCode).toBe(
      404,
    );
    expect((await admin.call('GET', '/api/v1/archives/inconnue/shares')).statusCode).toBe(404);
    clock.advance(20 * 60_000);
    const stale = await admin.call('POST', `/api/v1/archives/${ok.a.id}/shares`, body);
    expect(json<{ code: string }>(stale).code).toBe('reauth_required');
  });
});

describe('verrouillage d’urgence', () => {
  it('empêche tout lancement, manuel ou planifié', async () => {
    const r = await recipe({ everyHours: 1 });
    await db.owner.updateMany({ data: { lockdownAt: clock.now() } });
    const res = await admin.call('POST', `/api/v1/recipes/${r.id}/run`);
    expect(res.statusCode).toBe(409);
    expect(json<{ code: string }>(res).code).toBe('locked_down');
    clock.advance(3_600_000);
    await beat();
    expect(await app.recipesRuntime.recipes.tick()).toBe(0);
  });
});

describe('planification et reprise', () => {
  it('lance les recettes dues quand l’agent est libre et joignable, jamais une recette perturbante', async () => {
    const r = await recipe({ everyHours: 1 });
    expect(await app.recipesRuntime.recipes.tick()).toBe(0);
    clock.advance(3_600_000);
    await beat();
    await relogin();
    expect(await app.recipesRuntime.recipes.tick()).toBe(1);
    await app.recipesRuntime.recipes.idle();
    const jobs = json<{ jobs: JobView[] }>(
      await admin.call('GET', `/api/v1/recipes/${r.id}/jobs`),
    ).jobs;
    expect(jobs[0]).toMatchObject({ trigger: 'schedule', status: 'SUCCEEDED' });
    const audit = await db.auditEvent.findFirstOrThrow({ where: { type: 'job.started' } });
    expect(audit.actor).toBe('system');
    // Pas de rattrapage multiple : la prochaine échéance est repoussée.
    expect(await app.recipesRuntime.recipes.tick()).toBe(0);
    // Agent injoignable : l'échéance reste due.
    clock.advance(2 * 3_600_000);
    expect(await app.recipesRuntime.recipes.tick()).toBe(0);
    await beat();
    expect(await app.recipesRuntime.tick()).toMatchObject({ launched: 1 });
    // Défense en profondeur : une recette perturbante déjà due n'est jamais lancée automatiquement.
    await relogin();
    const d = await recipe(DISRUPTIVE, 'Perturbante');
    await db.recipe.update({
      where: { id: d.id },
      data: {
        nextRunAt: new Date(0),
        definition: { ...(d.definition as object), everyHours: 1 },
      },
    });
    await app.recipesRuntime.recipes.idle();
    await beat();
    expect(await app.recipesRuntime.recipes.tick()).toBe(0);
    await expect(
      app.recipesRuntime.recipes.launch(d.id, 'schedule', { actor: 'system', correlationId: 'x' }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('une exécution en cours au redémarrage devient INCONNUE et le rétablissement est retenté', async () => {
    const r = await recipe(DISRUPTIVE);
    const job = await db.job.create({
      data: {
        recipeId: r.id,
        recipeVersion: 1,
        status: 'RUNNING',
        trigger: 'manual',
        startedAt: clock.now(),
        steps: {
          create: [
            { position: 0, kind: 'command', label: 'a', status: 'OK' },
            { position: 1, kind: 'files', label: 'b', status: 'RUNNING' },
            { position: 2, kind: 'package', label: 'c', status: 'PENDING' },
            { position: 3, kind: 'deposit', label: 'd', status: 'PENDING' },
          ],
        },
      },
    });
    expect(await app.recipesRuntime.recipes.recover()).toBe(1);
    await app.recipesRuntime.recipes.idle();
    const after = json<JobView>(await admin.call('GET', `/api/v1/jobs/${job.id}`));
    expect(after).toMatchObject({ status: 'UNKNOWN', errorCode: 'console_restarted' });
    expect(after.steps.map((s) => s.status)).toEqual(['OK', 'FAILED', 'SKIPPED', 'SKIPPED', 'OK']);
    expect(ops.calls).toEqual(['cmd:start-app', 'clean']);
    expect((await db.auditEvent.findMany()).map((e) => e.type)).toContain('job.unknown');
    expect(await app.recipesRuntime.recipes.recover()).toBe(0);
    // Un rétablissement impossible au redémarrage ne bloque pas la reprise.
    await db.job.update({ where: { id: job.id }, data: { status: 'RUNNING' } });
    ops.fail.set('cmd:start-app', new OpError('timeout'));
    expect(await app.recipesRuntime.recipes.recover()).toBe(1);
    await app.recipesRuntime.recipes.idle();
  });
});

describe('contrôle d’accès', () => {
  it('refuse par défaut toute route de recettes sans session administrateur complète', async () => {
    const r = await recipe();
    await finished((await run(r.id)).id);
    const a = (await archivesOf())[0]!;
    const routes: [string, string][] = [
      ['GET', '/api/v1/destinations'],
      ['POST', '/api/v1/destinations'],
      ['DELETE', `/api/v1/destinations/${dest1.id}`],
      ['GET', `/api/v1/folders/${folderId}/recipes`],
      ['POST', `/api/v1/folders/${folderId}/recipes`],
      ['GET', `/api/v1/recipes/${r.id}`],
      ['PUT', `/api/v1/recipes/${r.id}`],
      ['DELETE', `/api/v1/recipes/${r.id}`],
      ['POST', `/api/v1/recipes/${r.id}/run`],
      ['GET', `/api/v1/recipes/${r.id}/jobs`],
      ['GET', '/api/v1/jobs/x'],
      ['POST', '/api/v1/jobs/x/cancel'],
      ['GET', `/api/v1/folders/${folderId}/archives`],
      ['GET', `/api/v1/archives/${a.id}`],
      ['PATCH', `/api/v1/archives/${a.id}`],
      ['POST', `/api/v1/archives/${a.id}/verify`],
      ['DELETE', `/api/v1/archives/${a.id}`],
      ['POST', `/api/v1/archives/${a.id}/key`],
      ['GET', `/api/v1/archives/${a.id}/download`],
      ['GET', `/api/v1/archives/${a.id}/shares`],
      ['POST', `/api/v1/archives/${a.id}/shares`],
      ['DELETE', '/api/v1/shares/x'],
    ];
    const bodyFor = (method: string, url: string): object => {
      if (url.endsWith('/destinations')) return { name: 'X', agentId, resourceId: 'coffre' };
      if (url.endsWith('/recipes')) return { name: 'X', agentId, definition: def() };
      if (method === 'PUT') return { name: 'X', definition: def() };
      if (method === 'PATCH') return { protected: true };
      if (url.endsWith('/shares')) return { ttlHours: 1, maxDownloads: 1 };
      return {};
    };
    for (const [method, url] of routes) {
      const res = await app.inject({
        method: method as 'GET',
        url,
        headers: { origin: 'http://localhost:4200' },
        ...(method === 'GET' || method === 'DELETE' ? {} : { payload: bodyFor(method, url) }),
      });
      expect([401, 403], `${method} ${url}`).toContain(res.statusCode);
    }
    expect(await archivesOf()).toHaveLength(1);
  });

  it('une défaillance interne du moteur ne laisse pas l’exécution « en cours »', async () => {
    const r = await recipe({}, 'Interne');
    const job = await db.job.create({
      data: {
        recipeId: r.id,
        recipeVersion: 99,
        status: 'QUEUED',
        trigger: 'manual',
        steps: { create: [] },
      },
    });
    const { engine } = app.recipesRuntime;
    expect(engine.reserve(agentId, job.id)).toBe(true);
    await engine.run(job.id, agentId, { actor: 'owner', correlationId: 'c' } as never);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
      status: 'FAILED',
    });
    expect(engine.reserve(agentId, 'autre')).toBe(true);
  });
});

describe('replis et défaillances internes', () => {
  async function oneArchive(over: Partial<RecipeDefinition> = {}) {
    const r = await recipe(over);
    await finished((await run(r.id)).id);
    return { r, a: (await archivesOf())[0]! };
  }

  it('une destination dont la ressource a disparu reste listée comme indisponible ; une copie jamais vérifiée n’a pas de date', async () => {
    const { a } = await oneArchive();
    expect(a.copies[0]!.verifiedAt).not.toBeNull();
    await db.archiveCopy.updateMany({ data: { verifiedAt: null } });
    expect((await archivesOf())[0]!.copies[0]!.verifiedAt).toBeNull();
    await db.agentResource.deleteMany({ where: { resourceId: 'coffre' } });
    const list = json<{ destinations: DestinationView[] }>(
      await admin.call('GET', '/api/v1/destinations'),
    ).destinations;
    expect(list.find((d) => d.name === 'Coffre')).toMatchObject({
      resourceLabel: 'coffre',
      available: false,
    });
  });

  it('traduit toute erreur inattendue en réponse générique', () => {
    expect(apiError(new Error('secret interne'))).toMatchObject({
      status: 502,
      code: 'agent_error',
    });
  });

  it('refuse de retirer une destination qui conserve encore des copies', async () => {
    const { r } = await oneArchive();
    // La recette passe sur une autre destination : la première ne sert plus, mais garde une copie.
    const put = await admin.call('PUT', `/api/v1/recipes/${r.id}`, {
      name: r.name,
      definition: def({ destinationIds: [dest2.id] }),
    });
    expect(put.statusCode).toBe(200);
    const res = await admin.call('DELETE', `/api/v1/destinations/${dest1.id}`);
    expect(res.statusCode).toBe(409);
    expect(json<{ code: string }>(res).code).toBe('destination_in_use');
  });

  it('ignore les copies supprimées (vérification, contrôle périodique, suppression) et signale un contrôle périodique en échec', async () => {
    const { a } = await oneArchive({ destinationIds: [dest1.id, dest2.id] });
    await db.archiveCopy.updateMany({
      where: { archiveId: a.id, destination: { name: 'Miroir' } },
      data: { status: 'DELETED' },
    });
    const v = json<ArchiveView>(await admin.call('POST', `/api/v1/archives/${a.id}/verify`));
    expect(v.copies.map((c) => c.status)).toEqual(['OK', 'DELETED']);
    // Contrôle périodique : copie conforme → succès journalisé.
    const ok = () =>
      db.auditEvent.count({ where: { type: 'archive.verified', result: 'success' } });
    const before = await ok();
    await db.archiveCopy.updateMany({ data: { verifiedAt: null } });
    expect(await app.recipesRuntime.archives.verifyDue()).toBe(1);
    expect(await ok()).toBe(before + 1);
    // Copie absente → échec journalisé.
    ops.dests.delete(`coffre/${a.name}`);
    await db.archiveCopy.updateMany({ data: { verifiedAt: null } });
    expect(await app.recipesRuntime.archives.verifyDue()).toBe(1);
    expect(
      await db.auditEvent.count({ where: { type: 'archive.verified', result: 'failure' } }),
    ).toBe(1);
    expect((await admin.call('DELETE', `/api/v1/archives/${a.id}`)).statusCode).toBe(204);
    expect(ops.calls.filter((c) => c === 'remove:miroir')).toHaveLength(0);
  });

  it('ne trace pas la sonde d’un octet du navigateur mais trace le début d’un vrai téléchargement', async () => {
    const { a } = await oneArchive();
    const count = () => db.auditEvent.count({ where: { type: 'archive.downloaded' } });
    const get = (range?: string) =>
      admin.call('GET', `/api/v1/archives/${a.id}/download`, undefined, range ? { range } : {});
    expect((await get('bytes=0-0')).statusCode).toBe(206);
    expect(await count()).toBe(0);
    expect((await get('bytes=0-')).statusCode).toBe(206);
    expect(await count()).toBe(1);
  });

  it('un échec non typé de l’agent devient « internal » ; un dépôt non conforme est refusé', async () => {
    const r = await recipe();
    ops.fail.set('pack', new Error('boom') as never);
    const job = await finished((await run(r.id)).id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'internal' });
    ops.fail.clear();
    vi.spyOn(ops, 'verify').mockResolvedValueOnce({
      present: true,
      bytes: 1,
      sha256: 'x',
      match: false,
    });
    const bad = await finished((await run(r.id)).id);
    expect(bad).toMatchObject({ status: 'FAILED', errorCode: 'deposit_failed' });
    expect(bad.steps.find((s) => s.kind === 'deposit')!.detail).toMatchObject({
      code: 'integrity_failed',
    });
  });

  it('un rétablissement en échec ne masque pas l’erreur initiale', async () => {
    const r = await recipe({
      steps: [
        { kind: 'command', commandId: 'stop-app', undoCommandId: 'start-app' },
        { kind: 'files', resourceId: 'docs', path: '', exclude: [] },
      ],
    });
    ops.fail.set('pack', new OpError('timeout'));
    ops.fail.set('cmd:start-app', new OpError('timeout'));
    const job = await finished((await run(r.id)).id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'timeout' });
  });

  it('finalise une exécution sans étape, et une reprise dont la finalisation échoue n’interrompt rien', async () => {
    const r = await recipe();
    const job = await db.job.create({
      data: { recipeId: r.id, recipeVersion: 1, status: 'RUNNING', trigger: 'manual' },
    });
    const ctx = { actor: 'owner', correlationId: 'c' };
    expect(await app.recipesRuntime.engine.finalize(job.id, agentId, ['start-app'], ctx)).toBe(
      true,
    );
    expect(await db.jobStep.count({ where: { jobId: job.id } })).toBe(1);

    await db.job.update({ where: { id: job.id }, data: { status: 'RUNNING' } });
    vi.spyOn(app.recipesRuntime.engine, 'finalize').mockRejectedValueOnce(new Error('boom'));
    expect(await app.recipesRuntime.recipes.recover()).toBe(1);
    await app.recipesRuntime.recipes.idle();
  });

  it('lance une version dont une destination a disparu : elle est nommée par son identifiant', async () => {
    const r = await recipe();
    const ver = await db.recipeVersion.findFirstOrThrow({ where: { recipeId: r.id } });
    await db.recipeVersion.update({
      where: { recipeId_version: { recipeId: r.id, version: ver.version } },
      data: { definition: { ...(ver.definition as object), destinationIds: ['fantome'] } },
    });
    await db.recipe.update({
      where: { id: r.id },
      data: { definition: { ...(ver.definition as object), destinationIds: ['fantome'] } },
    });
    const job = await finished((await run(r.id)).id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'destination_missing' });
    expect(job.steps.some((st) => st.label.includes('fantome'))).toBe(true);
  });

  it('refuse de modifier une recette inconnue ; libère l’agent si la création de l’exécution échoue', async () => {
    const put = await admin.call('PUT', '/api/v1/recipes/inconnue', {
      name: 'X',
      definition: def(),
    });
    expect(put.statusCode).toBe(404);
    const r = await recipe();
    vi.spyOn(db.job, 'create').mockRejectedValueOnce(new Error('base indisponible'));
    expect((await admin.call('POST', `/api/v1/recipes/${r.id}/run`)).statusCode).toBe(500);
    // L'agent n'est pas resté réservé.
    await run(r.id);
  });

  it('un lien dont le quota est pris entre-temps répond 404 ; l’annulation du client est transmise', async () => {
    const r = await recipe();
    await finished((await run(r.id)).id);
    const a = (await archivesOf())[0]!;
    const created = json<ShareCreated>(
      await admin.call('POST', `/api/v1/archives/${a.id}/shares`, { ttlHours: 1, maxDownloads: 2 }),
    );
    const token = created.url.split('/share/')[1]!.split('/')[0]!;
    const { shares } = app.recipesRuntime;
    vi.spyOn(db.shareLink, 'updateMany').mockResolvedValueOnce({ count: 0 });
    await expect(shares.download(token, undefined, 'c')).rejects.toMatchObject({ status: 404 });
    const served = await shares.download(token, undefined, 'c', new AbortController().signal);
    expect(served.size).toBe(1000);
    served.stream.destroy();
  });
});
