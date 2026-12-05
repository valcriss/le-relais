import type {
  ContinuityStatus,
  EnrollmentCreated,
  FileSourceView,
  FolderDetail,
  RemoteListing,
} from '@relais/contracts';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeAgent, type Listener, startAgentListener } from '../../../test/agents.js';
import {
  type Client,
  type FakeClock,
  type SeededOwner,
  RecordingCourier,
  db,
  keyring,
  loginFull,
  makeApp,
  makeContinuity,
  referentClient,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';
import { AuditService } from '../identity/application/audit.service.js';
import { composeDirectory } from '../referents/compose.js';

/** Droits des personnes de confiance sur les sources : refus par défaut, héritage depuis la seule racine. */
let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;
let courier: RecordingCourier;
let svc: ReturnType<typeof makeContinuity>;
let listener: Listener;
let stopAgent: () => Promise<void>;
let agent: FakeAgent;

interface Person {
  id: string;
  email: string;
}
let alice: Person;
let bob: Person;
let childA: string;
let rootB: string;
let sourceA: string;
let sourceB: string;

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const DOCS = { id: 'docs', kind: 'files', label: 'Docs', available: true };
const json = <T>(r: { json: () => unknown }) => r.json() as T;

beforeEach(async () => {
  await resetDb();
  courier = new RecordingCourier();
  ({ app, clock } = await makeApp(undefined, {}, undefined, { courier }));
  const shared = composeDirectory({ db, clock, keyring, audit: new AuditService(db, clock) });
  svc = makeContinuity(clock, courier, shared.directory, undefined, shared.hook);
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
  listener = await startAgentListener(app);
  await fixtures();
});
afterEach(async () => {
  await stopAgent?.();
  await listener.close();
});
afterAll(() => db.$disconnect());

const lastCode = (to: string) =>
  courier.sent
    .filter((m) => m.to === to)
    .map((m) => /\b(\d{6})\b/.exec(m.text)?.[1])
    .filter(Boolean)
    .at(-1)!;
const tokenFor = (to: string) =>
  courier.sent
    .filter((m) => m.to === to && m.text.includes('/acces#t='))
    .map((m) => /acces#t=([A-Za-z0-9_-]+)/.exec(m.text)![1]!)
    .at(-1)!;

async function person(name: string, email: string): Promise<Person> {
  const created = json<{ id: string }>(
    await admin.call('POST', '/api/v1/trusted-users', { displayName: `${name} Exemple` }),
  );
  await admin.call('PATCH', `/api/v1/trusted-users/${created.id}`, { firstName: name });
  const added = json<{ id: string }>(
    await admin.call('POST', `/api/v1/trusted-users/${created.id}/emails`, { email }),
  );
  const ok = await admin.call(
    'POST',
    `/api/v1/trusted-users/${created.id}/emails/${added.id}/verify`,
    { code: lastCode(email) },
  );
  expect(ok.statusCode).toBe(200);
  return { id: created.id, email };
}

async function fixtures(): Promise<void> {
  const mk = async (name: string, parentId?: string) =>
    json<FolderDetail>(
      await admin.call('POST', '/api/v1/folders', {
        template: 'generic',
        name,
        ...(parentId ? { parentId } : {}),
      }),
    ).id;
  const rootA = await mk('Dossier A');
  rootB = await mk('Secret B');
  childA = await mk('Enfant A', rootA);
  alice = await person('Alice', 'alice@exemple.test');
  bob = await person('Bob', 'bob@exemple.test');
  await admin.call('PUT', `/api/v1/roots/${rootA}/grants`, { trustedUserIds: [alice.id] });
  await admin.call('PUT', `/api/v1/roots/${rootB}/grants`, { trustedUserIds: [bob.id] });

  const created = json<EnrollmentCreated>(
    await admin.call('POST', '/api/v1/agents/enrollment', { name: 'NAS' }),
  );
  agent = await new FakeAgent(listener).prepare();
  expect((await agent.enroll(created.token)).status).toBe(201);
  await agent.heartbeat([DOCS]);
  const add = async (folderId: string, name: string) =>
    json<FileSourceView>(
      await admin.call('POST', `/api/v1/folders/${folderId}/sources`, {
        name,
        agentId: created.agent.id,
        resourceId: 'docs',
      }),
    ).id;
  sourceA = await add(childA, 'Documents A');
  sourceB = await add(rootB, 'Documents B');
  stopAgent = agent.serve((job) => {
    if (job.kind === 'fs.list') {
      return {
        body: JSON.stringify({
          entries: [
            { name: 'notes.txt', type: 'file', size: 3, modifiedAt: 1, sniffOk: true },
            { name: 'photo.png', type: 'file', size: png.length, modifiedAt: 2, sniffOk: true },
          ],
          truncated: false,
        }),
      };
    }
    if (job.kind === 'fs.thumb') return { body: png };
    return { meta: { size: 3, start: 0, end: 2, partial: false, sniffOk: true }, body: 'abc' };
  });
}

const status = async () =>
  JSON.parse(JSON.stringify(await svc.continuity.status())) as ContinuityStatus;
async function activate(): Promise<void> {
  await admin.call('POST', '/api/v1/continuity/arm');
  for (let i = 0; i < 4; i++) {
    const s = await status();
    if (!s.nextDueAt) break;
    clock.set(new Date(s.nextDueAt));
    await svc.continuity.tick();
    await svc.delivery.deliverDue();
  }
  expect((await status()).state).toBe('CONTINUITY_ACTIVE');
  admin = await loginFull(app, owner, clock);
  // L'activation avance l'horloge de plusieurs jours : l'agent (toujours actif) renouvelle son battement de cœur.
  expect((await agent.heartbeat([DOCS])).status).toBe(200);
}
async function enter(who: Person): Promise<Client> {
  const c = referentClient(app);
  const res = await c.call('POST', '/api/v1/referent/exchange', { token: tokenFor(who.email) });
  expect(res.statusCode).toBe(200);
  return c;
}

describe('sources de fichiers côté personnes de confiance', () => {
  it('chaque personne ne voit et ne lit que les sources des dossiers de SA racine', async () => {
    await activate();
    const a = await enter(alice);
    const b = await enter(bob);

    const own = json<{ sources: FileSourceView[] }>(
      await a.call('GET', `/api/v1/referent/folders/${childA}/sources`),
    );
    expect(own.sources.map((s) => s.name)).toEqual(['Documents A']);
    const listing = json<RemoteListing>(
      await a.call('GET', `/api/v1/referent/sources/${sourceA}/list`),
    );
    expect(listing.entries.map((e) => e.name)).toEqual(['notes.txt', 'photo.png']);

    const served = agent.seen.length;
    // Refus par défaut : le dossier et la source d'une autre racine sont introuvables (aucune fuite d'existence).
    const denied: [Client, string][] = [
      [a, `/api/v1/referent/folders/${rootB}/sources`],
      [a, `/api/v1/referent/sources/${sourceB}/list`],
      [a, `/api/v1/referent/sources/${sourceB}/content?path=notes.txt`],
      [a, `/api/v1/referent/sources/${sourceB}/thumb?path=photo.png`],
      [b, `/api/v1/referent/folders/${childA}/sources`],
      [b, `/api/v1/referent/sources/${sourceA}/list`],
      [b, `/api/v1/referent/sources/${sourceA}/content?path=notes.txt`],
      [b, `/api/v1/referent/sources/${sourceA}/thumb?path=photo.png`],
      [a, '/api/v1/referent/sources/inconnue/list'],
      [a, '/api/v1/referent/folders/inconnu/sources'],
    ];
    for (const [who, url] of denied) {
      const res = await who.call('GET', url);
      expect(res.statusCode, url).toBe(404);
      expect(res.body).not.toContain('Documents B');
    }
    // Rien n'a été demandé à l'agent pour ces refus.
    expect(agent.seen).toHaveLength(served);
    expect(await db.fileSource.count()).toBe(2);
  });

  it('téléchargement en pièce jointe seulement (jamais d’aperçu actif) ; miniatures en ligne ; audit nominatif', async () => {
    await activate();
    const a = await enter(alice);
    const dl = await a.call(
      'GET',
      `/api/v1/referent/sources/${sourceA}/content?path=notes.txt&inline=1`,
    );
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toBe('abc');
    expect(String(dl.headers['content-disposition'])).toMatch(/^attachment/);
    expect(dl.headers).toMatchObject({
      'content-type': 'application/octet-stream',
      'cache-control': 'private, no-store',
      'content-security-policy': "default-src 'none'; sandbox",
    });
    const thumb = await a.call('GET', `/api/v1/referent/sources/${sourceA}/thumb?path=photo.png`);
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toBe('image/jpeg');
    const ranged = await a.call(
      'GET',
      `/api/v1/referent/sources/${sourceA}/content?path=notes.txt`,
      undefined,
      { range: 'bytes=0-1' },
    );
    expect(ranged.statusCode).toBe(200);
    expect((await a.call('GET', `/api/v1/referent/sources/${sourceA}/content`)).statusCode).toBe(
      422,
    );
    expect((await a.call('GET', `/api/v1/referent/sources/${sourceA}/thumb`)).statusCode).toBe(409);
    const events = await db.auditEvent.findMany({ where: { type: 'source.download' } });
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events.every((e) => e.actor === `trusted:${alice.id}`)).toBe(true);
  });

  it('les droits sont revérifiés à chaque lecture : retirer l’ACL coupe l’accès aussitôt', async () => {
    await activate();
    const a = await enter(alice);
    expect((await a.call('GET', `/api/v1/referent/sources/${sourceA}/list`)).statusCode).toBe(200);
    const rootA = (await db.folder.findUniqueOrThrow({ where: { id: childA } })).parentId!;
    await admin.call('PUT', `/api/v1/roots/${rootA}/grants`, { trustedUserIds: [] });
    expect((await a.call('GET', `/api/v1/referent/sources/${sourceA}/list`)).statusCode).toBe(404);
    expect((await a.call('GET', `/api/v1/referent/folders/${childA}/sources`)).statusCode).toBe(
      404,
    );
  });

  it('un agent hors ligne est signalé clairement aux personnes de confiance', async () => {
    await activate();
    const a = await enter(alice);
    await stopAgent();
    clock.advance(100_000);
    const res = await a.call('GET', `/api/v1/referent/sources/${sourceA}/list`);
    expect(res.statusCode).toBe(503);
    expect(json<{ code: string }>(res).code).toBe('agent_unavailable');
    const sources = json<{ sources: FileSourceView[] }>(
      await a.call('GET', `/api/v1/referent/folders/${childA}/sources`),
    );
    expect(sources.sources[0]!.agentStatus).toBe('offline');
  });

  it('sans session de personne de confiance : refus ; les sessions ne se substituent pas', async () => {
    await activate();
    const a = await enter(alice);
    const anon = referentClient(app);
    const urls = [
      `/api/v1/referent/folders/${childA}/sources`,
      `/api/v1/referent/sources/${sourceA}/list`,
      `/api/v1/referent/sources/${sourceA}/content?path=notes.txt`,
      `/api/v1/referent/sources/${sourceA}/thumb?path=photo.png`,
    ];
    for (const url of urls) {
      expect((await anon.call('GET', url)).statusCode, url).toBe(401);
      // Le cookie de l'administrateur n'ouvre pas l'espace des personnes de confiance.
      expect((await admin.call('GET', url)).statusCode, url).toBe(401);
    }
    // Et la session d'une personne de confiance n'ouvre pas l'administration.
    for (const url of [
      `/api/v1/folders/${childA}/sources`,
      `/api/v1/sources/${sourceA}/list`,
      `/api/v1/sources/${sourceA}/content?path=notes.txt`,
      '/api/v1/agents',
    ]) {
      expect((await a.call('GET', url)).statusCode, url).toBe(401);
    }
    for (const [method, url, body] of [
      [
        'POST',
        `/api/v1/folders/${childA}/sources`,
        { name: 'x', agentId: 'a', resourceId: 'docs' },
      ],
      ['PATCH', `/api/v1/sources/${sourceA}`, { name: 'x' }],
      ['DELETE', `/api/v1/sources/${sourceA}`],
      ['POST', '/api/v1/agents/enrollment', { name: 'x' }],
    ] as const) {
      const res = await a.call(method, url, body);
      expect([401, 403], `${method} ${url}`).toContain(res.statusCode);
    }
    expect(await db.fileSource.count()).toBe(2);
  });
});
