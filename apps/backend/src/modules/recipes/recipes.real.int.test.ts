import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type {
  AgentView,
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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type AgentWorkspace,
  AgentProcess,
  type Listener,
  agentBinary,
  agentWorkspace,
  goAvailable,
  startAgentListener,
} from '../../../test/agents.js';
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

/**
 * Sauvegarde et restauration de bout en bout avec le binaire Go RÉEL de l'agent, sur une arborescence et des
 * « commandes » synthétiques (de simples scripts Node écrivant dans des fichiers jetables). Aucun serveur de
 * production, aucun service réel n'est arrêté, aucun destinataire réel n'est joint.
 */
const haveGo = await goAvailable();
if (!haveGo && process.env['CI'])
  throw new Error('La toolchain Go est requise pour les tests de l’agent.');
const suite = haveGo ? describe : describe.skip;
const run = promisify(execFile);

let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;
let listener: Listener;
let bin: string;
let ws: AgentWorkspace;
let proc: AgentProcess | undefined;
let events: string;
let dumpBody: string;

const json = <T>(r: { json: () => unknown }) => r.json() as T;
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

beforeAll(async () => {
  if (haveGo) bin = await agentBinary();
}, 180_000);

const node = process.execPath;
const script = (code: string) => [node, '-e', code];

beforeEach(async () => {
  await resetDb();
  ({ app, clock } = await makeApp());
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
  listener = await startAgentListener(app);
  ws = await agentWorkspace({ files: { 'photo.txt': 'une photo', 'tmp.tmp': 'jetable' } });
  await mkdir(join(ws.dir, 'coffre'), { recursive: true });
  await mkdir(ws.state, { recursive: true });
  events = join(ws.dir, 'evenements.log');
  dumpBody = 'CREATE TABLE exemple (id integer);\n';
  const append = (word: string) =>
    script(
      `require('fs').appendFileSync(${JSON.stringify(events)}, ${JSON.stringify(word + '\n')})`,
    );
  const env = process.platform === 'win32' ? { SystemRoot: process.env['SystemRoot'] ?? '' } : {};
  await writeFile(
    ws.policy,
    JSON.stringify({
      resources: [
        { id: 'docs', kind: 'files', label: 'Documents de test', root: ws.root },
        { id: 'coffre', kind: 'archives', label: 'Coffre de test', root: join(ws.dir, 'coffre') },
      ],
      commands: [
        {
          id: 'dump-db',
          label: 'Export de test',
          argv: script(`process.stdout.write(${JSON.stringify(dumpBody)})`),
          env,
          timeoutSec: 60,
          output: 'stdout',
        },
        {
          id: 'dump-ko',
          label: 'Export en échec',
          argv: script(`process.stderr.write('echec simule'); process.exit(3)`),
          env,
          timeoutSec: 60,
          output: 'stdout',
        },
        {
          id: 'stop-app',
          label: 'Arrêt simulé',
          argv: append('stop'),
          env,
          timeoutSec: 60,
          disruptive: true,
        },
        { id: 'start-app', label: 'Démarrage simulé', argv: append('start'), env, timeoutSec: 60 },
      ],
    }),
  );
});

afterEach(async () => {
  await proc?.stop();
  proc = undefined;
  await app.recipesRuntime.recipes.idle();
  await listener.close();
});
afterAll(() => db.$disconnect());

async function until(check: () => Promise<boolean>, what: string, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Délai dépassé : ${what}`);
}

/** Agent Go enrôlé et en ligne ; destination, dossier et recette prêts. */
async function setup(over: Partial<RecipeDefinition> = {}) {
  const created = json<EnrollmentCreated>(
    await admin.call('POST', '/api/v1/agents/enrollment', { name: 'Agent Go' }),
  );
  const tokenFile = join(ws.dir, 'jeton');
  await writeFile(tokenFile, created.token);
  const enrolled = await new AgentProcess(bin, [
    'enroll',
    '-state',
    ws.state,
    '-console',
    listener.url,
    '-ca-sha256',
    listener.caSha256,
    '-token-file',
    tokenFile,
  ]).runToEnd();
  expect(enrolled.code, enrolled.output).toBe(0);
  proc = new AgentProcess(bin, ['run', '-state', ws.state, '-policy', ws.policy]).start();
  const agentId = created.agent.id;
  await until(async () => {
    const v = json<AgentView>(await admin.call('GET', `/api/v1/agents/${agentId}`));
    return v.status === 'online' && v.resources.length === 6;
  }, 'agent en ligne avec ses ressources');
  const folder = json<FolderDetail>(
    await admin.call('POST', '/api/v1/folders', { template: 'generic', name: 'Serveur' }),
  );
  const dest = json<DestinationView>(
    await admin.call('POST', '/api/v1/destinations', {
      name: 'Coffre',
      agentId,
      resourceId: 'coffre',
    }),
  );
  const definition: RecipeDefinition = {
    steps: [
      { kind: 'command', commandId: 'stop-app', undoCommandId: 'start-app' },
      { kind: 'files', resourceId: 'docs', path: '', exclude: ['*.tmp'] },
      { kind: 'command', commandId: 'dump-db' },
    ],
    encrypt: true,
    destinationIds: [dest.id],
    keepLast: 5,
    everyHours: null,
    allowSharing: true,
    ...over,
  };
  const res = await admin.call('POST', `/api/v1/folders/${folder.id}/recipes`, {
    name: 'Sauvegarde réelle',
    agentId,
    definition,
  });
  expect(res.statusCode, res.body).toBe(201);
  return { agentId, folderId: folder.id, recipe: json<RecipeView>(res) };
}

async function launch(recipeId: string): Promise<JobView> {
  const res = await admin.call('POST', `/api/v1/recipes/${recipeId}/run`);
  expect(res.statusCode, res.body).toBe(202);
  const id = json<JobView>(res).id;
  await app.recipesRuntime.recipes.idle();
  return json<JobView>(await admin.call('GET', `/api/v1/jobs/${id}`));
}

const lines = async (f: string) =>
  (await readFile(f, 'utf8').catch(() => '')).split('\n').filter(Boolean);

suite('recettes de sauvegarde avec l’agent Go réel', () => {
  it('sauvegarde, chiffre, dépose, vérifie, partage puis restaure une archive identique aux fixtures', async () => {
    const { folderId, recipe } = await setup();
    const job = await launch(recipe.id);
    expect(job, JSON.stringify(job.steps)).toMatchObject({ status: 'SUCCEEDED', errorCode: null });
    // Service arrêté puis rétabli ; répertoire de travail nettoyé ; archive déposée dans le coffre.
    expect(await lines(events)).toEqual(['stop', 'start']);
    expect(await readdir(join(ws.state, 'staging'))).toEqual([]);
    const stored = await readdir(join(ws.dir, 'coffre'));
    const [archive] = json<{ archives: ArchiveView[] }>(
      await admin.call('GET', `/api/v1/folders/${folderId}/archives`),
    ).archives;
    expect(stored).toEqual([archive!.name]);
    expect(archive).toMatchObject({ encrypted: true });
    expect(archive!.name.endsWith('.tar.gz.enc')).toBe(true);
    const onDisk = await readFile(join(ws.dir, 'coffre', archive!.name));
    expect(sha(onDisk)).toBe(archive!.sha256);
    expect(onDisk.subarray(0, 10).toString()).toBe('RELAISENC1');
    expect(onDisk.includes(Buffer.from('CREATE TABLE'))).toBe(false);

    // Téléchargement par la console (flux de l'agent) : octets identiques au fichier du coffre.
    const dl = await admin.call('GET', `/api/v1/archives/${archive!.id}/download`);
    expect(dl.statusCode).toBe(200);
    expect(sha(dl.rawPayload)).toBe(archive!.sha256);

    // Partage par lien temporaire : même contenu, quota respecté.
    const share = json<ShareCreated>(
      await admin.call('POST', `/api/v1/archives/${archive!.id}/shares`, {
        ttlHours: 1,
        maxDownloads: 1,
      }),
    );
    const path = new URL(share.url).pathname;
    const shared = await app.inject({ method: 'GET', url: path });
    expect(shared.statusCode).toBe(200);
    expect(sha(shared.rawPayload)).toBe(archive!.sha256);
    expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(404);

    // Restauration hors Le Relais : clé exportée, déchiffrement par l'agent, extraction, empreintes, contenu.
    const key = json<ArchiveKey>(
      await admin.call('POST', `/api/v1/archives/${archive!.id}/key`),
    ).key;
    const keyFile = join(ws.dir, 'cle.txt');
    await writeFile(keyFile, key);
    const plain = join(ws.dir, 'restauree.tar.gz');
    const dec = await new AgentProcess(bin, [
      'decrypt',
      '--key-file',
      keyFile,
      join(ws.dir, 'coffre', archive!.name),
      plain,
    ]).runToEnd();
    expect(dec.code, dec.output).toBe(0);
    const out = join(ws.dir, 'restauration');
    await mkdir(out, { recursive: true });
    await run('tar', ['-xzf', 'restauree.tar.gz', '-C', 'restauration'], { cwd: ws.dir });
    expect((await readdir(out)).sort()).toEqual([
      'README.md',
      'checksums.sha256',
      'commands',
      'files',
      'manifest.json',
    ]);
    const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8')) as {
      format: string;
      encrypted: boolean;
      steps: object[];
    };
    expect(manifest).toMatchObject({ format: 'relais-archive/1', encrypted: true });
    expect(JSON.stringify(manifest)).not.toContain(ws.root);
    for (const line of await lines(join(out, 'checksums.sha256'))) {
      const [sum, name] = line.split('  ') as [string, string];
      expect(sha(await readFile(join(out, name))), name).toBe(sum);
    }
    expect(await readFile(join(out, 'commands', '3-dump-db.out'), 'utf8')).toBe(dumpBody);
    const files = join(ws.dir, 'restauration-fichiers');
    await mkdir(files, { recursive: true });
    await run('tar', ['-xzf', 'restauration/files/2-docs.tar.gz', '-C', 'restauration-fichiers'], {
      cwd: ws.dir,
    });
    expect(await readFile(join(files, 'photo.txt'), 'utf8')).toBe('une photo');
    expect(await readFile(join(files, 'notes.txt'), 'utf8')).toBe('0123456789');
    expect(await readFile(join(files, 'sous-dossier', 'interieur.txt'), 'utf8')).toBe(
      'dans le sous-dossier',
    );
    // L'exclusion *.tmp est respectée.
    await expect(stat(join(files, 'tmp.tmp'))).rejects.toThrow();

    // Le coffre est altéré : le contrôle d'intégrité le détecte et la copie n'est plus partageable.
    const stamp = Buffer.from(onDisk);
    stamp[stamp.length - 1] = stamp[stamp.length - 1]! ^ 0xff;
    await writeFile(join(ws.dir, 'coffre', archive!.name), stamp);
    const checked = json<ArchiveView>(
      await admin.call('POST', `/api/v1/archives/${archive!.id}/verify`),
    );
    expect(checked.copies[0]!.status).toBe('CORRUPT');
    // Un déchiffrement avec la mauvaise donnée échoue sans laisser de sortie.
    const bad = await new AgentProcess(bin, [
      'decrypt',
      '--key-file',
      keyFile,
      join(ws.dir, 'coffre', archive!.name),
      join(ws.dir, 'sortie-corrompue'),
    ]).runToEnd();
    expect(bad.code).toBe(1);
    await expect(stat(join(ws.dir, 'sortie-corrompue'))).rejects.toThrow();
  });

  it('une commande en échec rétablit le service, ne dépose rien et ne divulgue aucun secret', async () => {
    const { folderId, recipe } = await setup({
      steps: [
        { kind: 'command', commandId: 'stop-app', undoCommandId: 'start-app' },
        { kind: 'command', commandId: 'dump-ko' },
      ],
    });
    const job = await launch(recipe.id);
    expect(job).toMatchObject({ status: 'FAILED', errorCode: 'command_failed' });
    expect(await lines(events)).toEqual(['stop', 'start']);
    expect(job.steps.at(-1)).toMatchObject({ kind: 'undo', status: 'OK' });
    expect(await readdir(join(ws.dir, 'coffre'))).toEqual([]);
    expect(await readdir(join(ws.state, 'staging'))).toEqual([]);
    expect(
      json<{ archives: ArchiveView[] }>(
        await admin.call('GET', `/api/v1/folders/${folderId}/archives`),
      ).archives,
    ).toHaveLength(0);
  });

  it('conserve chaque archive : une nouvelle exécution n’écrase jamais la précédente', async () => {
    const { recipe } = await setup({ encrypt: false });
    const first = await launch(recipe.id);
    expect(first.status).toBe('SUCCEEDED');
    const [name] = await readdir(join(ws.dir, 'coffre'));
    const before = await readFile(join(ws.dir, 'coffre', name!));
    const second = await launch(recipe.id);
    expect(second.status).toBe('SUCCEEDED');
    expect(await readdir(join(ws.dir, 'coffre'))).toHaveLength(2);
    expect(await readFile(join(ws.dir, 'coffre', name!))).toEqual(before);
  });
});
