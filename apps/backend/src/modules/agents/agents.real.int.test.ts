import { randomBytes } from 'node:crypto';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  AgentView,
  EnrollmentCreated,
  FileSourceView,
  FolderDetail,
  RemoteListing,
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
 * Tests RÉELS et isolés : le binaire Go de l'agent, compilé ici, dialogue en mTLS avec une vraie écoute de la
 * console sur 127.0.0.1, sur une arborescence synthétique. Aucun serveur de production n'est joignable.
 * La toolchain Go est obligatoire en CI ; hors CI, ces tests sont ignorés si Go est absent.
 */
const haveGo = await goAvailable();
if (!haveGo && process.env['CI'])
  throw new Error('La toolchain Go est requise pour les tests de l’agent.');
const suite = haveGo ? describe : describe.skip;

let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;
let listener: Listener;
let bin: string;
let ws: AgentWorkspace;
let symlinked = false;
const procs: AgentProcess[] = [];

beforeAll(async () => {
  if (haveGo) bin = await agentBinary();
}, 180_000);

beforeEach(async () => {
  await resetDb();
  ({ app, clock } = await makeApp());
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
  listener = await startAgentListener(app);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  ws = await agentWorkspace({
    files: { 'photo.png': png, 'faux.pdf': 'ceci n’est pas un PDF', 'vide.txt': '' },
  });
  await mkdir(ws.state, { recursive: true });
  // Évasions : lien symbolique vers l'extérieur (indisponible sans privilège sous Windows).
  symlinked = false;
  try {
    await symlink(ws.outside, join(ws.root, 'evasion'), 'dir');
    await symlink(join(ws.outside, 'secret.txt'), join(ws.root, 'lien.txt'));
    symlinked = true;
  } catch {
    symlinked = false;
  }
});

afterEach(async () => {
  await Promise.all(procs.splice(0).map((p) => p.stop()));
  await listener.close();
});
afterAll(() => db.$disconnect());

const json = <T>(r: { json: () => unknown }) => r.json() as T;

async function enrollment(name = 'Agent Go de test') {
  const res = await admin.call('POST', '/api/v1/agents/enrollment', { name });
  expect(res.statusCode).toBe(201);
  return json<EnrollmentCreated>(res);
}

async function tokenFile(token: string): Promise<string> {
  const f = join(ws.dir, `jeton-${randomBytes(4).toString('hex')}`);
  await writeFile(f, token);
  return f;
}

const enrollArgs = (file: string) => [
  'enroll',
  '-state',
  ws.state,
  '-console',
  listener.url,
  '-ca-sha256',
  listener.caSha256,
  '-token-file',
  file,
];

async function runAgent(): Promise<AgentProcess> {
  const p = new AgentProcess(bin, ['run', '-state', ws.state, '-policy', ws.policy]).start();
  procs.push(p);
  return p;
}

async function until(check: () => Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Délai dépassé : ${what}`);
}

const view = async (id: string) => json<AgentView>(await admin.call('GET', `/api/v1/agents/${id}`));

/** Enrôle puis démarre l'agent Go ; retourne l'agent et une source sur « docs ». */
async function liveAgent() {
  const created = await enrollment();
  const res = await new AgentProcess(bin, enrollArgs(await tokenFile(created.token))).runToEnd();
  expect(res.code, res.output).toBe(0);
  const proc = await runAgent();
  const id = created.agent.id;
  await until(async () => {
    const v = await view(id);
    return v.status === 'online' && v.resources.some((r) => r.id === 'docs' && r.available);
  }, 'agent en ligne');
  const folder = json<FolderDetail>(
    await admin.call('POST', '/api/v1/folders', { template: 'generic', name: 'Dossier A' }),
  );
  const src = json<FileSourceView>(
    await admin.call('POST', `/api/v1/folders/${folder.id}/sources`, {
      name: 'Documents',
      agentId: id,
      resourceId: 'docs',
    }),
  );
  return { created, proc, id, folderId: folder.id, sid: src.id };
}

suite('agent Go réel (mTLS, politique locale, confinement)', () => {
  it('s’enrôle avec le jeton à usage unique, sans jamais l’afficher, et refuse un second usage', async () => {
    const created = await enrollment();
    const file = await tokenFile(created.token);
    const first = await new AgentProcess(bin, enrollArgs(file)).runToEnd();
    expect(first.code, first.output).toBe(0);
    expect(first.output).not.toContain(created.token);
    const again = await new AgentProcess(bin, [
      ...enrollArgs(file).slice(0, 1),
      '-state',
      join(ws.dir, 'autre-etat'),
      ...enrollArgs(file).slice(3),
    ]).runToEnd();
    expect(again.code).toBe(1);
    expect(again.output).toContain('impossible');
    expect(again.output).not.toContain(created.token);
  });

  it('refuse l’enrôlement si l’empreinte de l’autorité ne correspond pas (console usurpée)', async () => {
    const created = await enrollment();
    const args = enrollArgs(await tokenFile(created.token));
    args[args.indexOf('-ca-sha256') + 1] = 'ab'.repeat(32);
    const res = await new AgentProcess(bin, args).runToEnd();
    expect(res.code).toBe(1);
    expect(res.output).toContain('empreinte');
    // Le jeton n'a pas été consommé : l'enrôlement légitime reste possible.
    const ok = await new AgentProcess(bin, enrollArgs(await tokenFile(created.token))).runToEnd();
    expect(ok.code, ok.output).toBe(0);
  });

  it('déclare ses ressources locales, jamais les chemins du serveur cible', async () => {
    const { id } = await liveAgent();
    const v = await view(id);
    expect(v.version).toBeTruthy();
    expect(v.compatible).toBe(true);
    expect(v.resources).toMatchObject([
      { id: 'docs', kind: 'files', label: 'Documents de test', available: true },
    ]);
    expect(JSON.stringify(v)).not.toContain(ws.root);
    expect(Number(v.health['jobsServed'] ?? 0)).toBeGreaterThanOrEqual(0);
    expect(v.health['os']).toBeTruthy();
    expect(v.resources[0]!.freeBytes).toBeGreaterThan(0);
  });

  it('navigue, lit (plage), prévisualise et produit des miniatures sur une vraie arborescence', async () => {
    const { sid } = await liveAgent();
    const root = json<RemoteListing>(await admin.call('GET', `/api/v1/sources/${sid}/list`));
    const names = root.entries.map((e) => e.name);
    expect(names).toEqual(
      expect.arrayContaining(['notes.txt', 'photo.png', 'faux.pdf', 'sous-dossier', 'vide.txt']),
    );
    expect(names).not.toContain('secret.txt');
    const by = Object.fromEntries(root.entries.map((e) => [e.name, e]));
    expect(by['notes.txt']).toMatchObject({
      type: 'file',
      size: 10,
      mimeType: 'text/plain',
      previewable: true,
    });
    expect(by['photo.png']).toMatchObject({
      mimeType: 'image/png',
      previewable: true,
      thumbnail: true,
    });
    expect(by['faux.pdf']).toMatchObject({ previewable: false }); // signature différente de l'extension
    expect(by['sous-dossier']).toMatchObject({ type: 'dir' });

    const sub = json<RemoteListing>(
      await admin.call('GET', `/api/v1/sources/${sid}/list?path=sous-dossier`),
    );
    expect(sub.entries.map((e) => e.name)).toEqual(['interieur.txt']);

    const full = await admin.call('GET', `/api/v1/sources/${sid}/content?path=notes.txt`);
    expect(full.statusCode).toBe(200);
    expect(full.body).toBe('0123456789');
    const part = await admin.call(
      'GET',
      `/api/v1/sources/${sid}/content?path=notes.txt`,
      undefined,
      { range: 'bytes=2-4' },
    );
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe('234');
    expect(part.headers['content-range']).toBe('bytes 2-4/10');
    const tail = await admin.call(
      'GET',
      `/api/v1/sources/${sid}/content?path=notes.txt`,
      undefined,
      { range: 'bytes=-3' },
    );
    expect(tail.body).toBe('789');
    const open = await admin.call(
      'GET',
      `/api/v1/sources/${sid}/content?path=notes.txt`,
      undefined,
      { range: 'bytes=50-60' },
    );
    expect(open.statusCode).toBe(416);
    const empty = await admin.call('GET', `/api/v1/sources/${sid}/content?path=vide.txt`);
    expect(empty.statusCode).toBe(200);
    expect(empty.body).toBe('');
    const inline = await admin.call(
      'GET',
      `/api/v1/sources/${sid}/content?path=notes.txt&inline=1`,
    );
    expect(String(inline.headers['content-disposition'])).toMatch(/^inline/);
    const fake = await admin.call('GET', `/api/v1/sources/${sid}/content?path=faux.pdf&inline=1`);
    expect(String(fake.headers['content-disposition'])).toMatch(/^attachment/);

    const thumb = await admin.call('GET', `/api/v1/sources/${sid}/thumb?path=photo.png`);
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toBe('image/jpeg');
    expect(thumb.rawPayload.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))).toBe(true);
    expect((await admin.call('GET', `/api/v1/sources/${sid}/thumb?path=faux.pdf`)).statusCode).toBe(
      409,
    );
    expect(
      (await admin.call('GET', `/api/v1/sources/${sid}/content?path=absent.txt`)).statusCode,
    ).toBe(404);
    expect(
      (await admin.call('GET', `/api/v1/sources/${sid}/content?path=sous-dossier`)).statusCode,
    ).toBe(404);
    expect((await admin.call('GET', `/api/v1/sources/${sid}/list?path=notes.txt`)).statusCode).toBe(
      404,
    );
  });

  it('applique SA politique locale même si la console envoie des ordres hostiles', async () => {
    const { id } = await liveAgent();
    const submit = (spec: { kind: string; resourceId: string; path: string; range?: string }) =>
      app.agentsRuntime.broker.submit(id, spec as never, 10_000);
    const code = async (spec: Parameters<typeof submit>[0]) => {
      const out = await submit(spec);
      if (out.ok) out.body.destroy();
      return out.ok ? 'ok' : out.code;
    };
    // Sortie de racine, chemin absolu, ressource non déclarée, ordre inconnu : refusés PAR L'AGENT.
    expect(
      await code({ kind: 'fs.read', resourceId: 'docs', path: '../secret-hors-racine/secret.txt' }),
    ).toBe('forbidden_path');
    expect(
      await code({
        kind: 'fs.read',
        resourceId: 'docs',
        path: 'sous-dossier/../../secret-hors-racine/secret.txt',
      }),
    ).toBe('forbidden_path');
    expect(await code({ kind: 'fs.list', resourceId: 'docs', path: '..' })).toBe('forbidden_path');
    expect(await code({ kind: 'fs.read', resourceId: 'docs', path: '/etc/passwd' })).toBe(
      'forbidden_path',
    );
    expect(await code({ kind: 'fs.read', resourceId: 'docs', path: 'a\\..\\..\\x' })).toBe(
      'forbidden_path',
    );
    expect(await code({ kind: 'fs.read', resourceId: 'etc', path: 'passwd' })).toBe('not_found');
    expect(await code({ kind: 'fs.list', resourceId: 'docs', path: ws.outside })).toBe(
      'forbidden_path',
    );
    expect(await code({ kind: 'shell.exec', resourceId: 'docs', path: '' })).toBe('bad_job');
    expect(await code({ kind: 'docker.rm', resourceId: 'docs', path: 'x' })).toBe('bad_job');
    expect(
      await code({
        kind: 'fs.read',
        resourceId: 'docs',
        path: 'notes.txt',
        range: 'bytes=0-1,5-6',
      }),
    ).toBe('range_not_satisfiable');
    expect(await code({ kind: 'fs.read', resourceId: 'docs', path: 'notes.txt' })).toBe('ok');
    if (symlinked) {
      // Un lien symbolique placé dans la racine ne permet jamais d'en sortir.
      expect(await code({ kind: 'fs.read', resourceId: 'docs', path: 'lien.txt' })).not.toBe('ok');
      expect(
        await code({ kind: 'fs.read', resourceId: 'docs', path: 'evasion/secret.txt' }),
      ).not.toBe('ok');
      expect(await code({ kind: 'fs.list', resourceId: 'docs', path: 'evasion' })).not.toBe('ok');
    }
  });

  it('ne liste jamais les liens symboliques ni le contenu hors racine', async () => {
    const { sid } = await liveAgent();
    const root = json<RemoteListing>(await admin.call('GET', `/api/v1/sources/${sid}/list`));
    expect(root.entries.map((e) => e.name)).not.toEqual(expect.arrayContaining(['evasion']));
    expect(root.entries.map((e) => e.name)).not.toContain('lien.txt');
    for (const path of ['evasion/secret.txt', 'lien.txt']) {
      const res = await admin.call(
        'GET',
        `/api/v1/sources/${sid}/content?path=${encodeURIComponent(path)}`,
      );
      expect(res.statusCode, path).toBe(404);
      expect(res.body).not.toContain('SECRET');
    }
  });

  it('renouvelle son certificat à l’approche de l’échéance sans interruption de service', async () => {
    const created = await enrollment();
    const enrolled = await new AgentProcess(
      bin,
      enrollArgs(await tokenFile(created.token)),
    ).runToEnd();
    expect(enrolled.code, enrolled.output).toBe(0);
    const id = created.agent.id;
    const before = (await db.agent.findUniqueOrThrow({ where: { id } })).certFingerprint;
    await db.agent.update({
      where: { id },
      data: { certExpiresAt: new Date(clock.now().getTime() + 5 * 86_400_000) },
    });
    const proc = await runAgent();
    await until(
      async () => (await db.agent.findUniqueOrThrow({ where: { id } })).certFingerprint !== before,
      'certificat renouvelé',
      8000,
    ).catch((e: Error) => {
      throw new Error(e.message + ' | ' + proc.output);
    });
    const row = await db.agent.findUniqueOrThrow({ where: { id } });
    expect(row.certExpiresAt!.getTime()).toBeGreaterThan(clock.now().getTime() + 80 * 86_400_000);
    // Le service continue avec le nouveau certificat.
    const folder = json<FolderDetail>(
      await admin.call('POST', '/api/v1/folders', { template: 'generic', name: 'D' }),
    );
    const src = json<FileSourceView>(
      await admin.call('POST', `/api/v1/folders/${folder.id}/sources`, {
        name: 'S',
        agentId: id,
        resourceId: 'docs',
      }),
    );
    expect(src.id).toBeTruthy();
    await until(
      async () => (await admin.call('GET', `/api/v1/sources/${src.id}/list`)).statusCode === 200,
      'lecture après renouvellement',
      8000,
    ).catch((e: Error) => {
      throw new Error(e.message + ' | ' + proc.output);
    });
  }, 60_000);

  it('la révocation coupe l’accès : l’agent est refusé et la console ne l’interroge plus', async () => {
    const { proc, id, sid } = await liveAgent();
    expect((await admin.call('GET', `/api/v1/sources/${sid}/list`)).statusCode).toBe(200);
    expect((await admin.call('POST', `/api/v1/agents/${id}/revoke`)).statusCode).toBe(200);
    const res = await admin.call('GET', `/api/v1/sources/${sid}/list`);
    expect(res.statusCode).toBe(503);
    await until(
      async () => proc.output.includes('certificat refusé'),
      'refus constaté par l’agent',
    );
  });

  it('un agent arrêté devient hors ligne ; son retour rétablit l’accès', async () => {
    const { proc, sid, id } = await liveAgent();
    await proc.stop();
    clock.advance(100_000);
    const down = await admin.call('GET', `/api/v1/sources/${sid}/list`);
    expect(down.statusCode).toBe(503);
    expect(json<{ code: string }>(down).code).toBe('agent_unavailable');
    expect((await view(id)).status).toBe('offline');
    await runAgent();
    await until(
      async () => (await admin.call('GET', `/api/v1/sources/${sid}/list`)).statusCode === 200,
      'agent de retour',
    );
  });

  it('une ressource retirée de la politique locale disparaît ; la politique reste maître', async () => {
    const { id, proc } = await liveAgent();
    await proc.stop();
    await writeFile(
      ws.policy,
      JSON.stringify({
        resources: [{ id: 'photos', kind: 'files', label: 'Photos', root: ws.root }],
      }),
    );
    await runAgent();
    await until(
      async () => (await view(id)).resources.map((r) => r.id).join() === 'photos',
      'ressources mises à jour',
    );
  });

  it('refuse de démarrer sans politique valide ou sans enrôlement', async () => {
    const noPolicy = await new AgentProcess(bin, [
      'run',
      '-state',
      ws.state,
      '-policy',
      join(ws.dir, 'absente.json'),
    ]).runToEnd();
    expect(noPolicy.code).toBe(1);
    const notEnrolled = await new AgentProcess(bin, [
      'run',
      '-state',
      ws.state,
      '-policy',
      ws.policy,
    ]).runToEnd();
    expect(notEnrolled.code).toBe(1);
    expect(notEnrolled.output).toContain('non enrôlé');
    await writeFile(
      ws.policy,
      JSON.stringify({ resources: [{ id: 'x', kind: 'docker', label: 'x', root: '/' }] }),
    );
    const bad = await new AgentProcess(bin, [
      'run',
      '-state',
      ws.state,
      '-policy',
      ws.policy,
    ]).runToEnd();
    expect(bad.code).toBe(1);
  });
});
