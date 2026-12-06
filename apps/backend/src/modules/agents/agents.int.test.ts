import type {
  AgentView,
  EnrollmentCreated,
  FileSourceView,
  FolderDetail,
  RemoteListing,
} from '@relais/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Answer,
  FakeAgent,
  type Listener,
  foreignIdentity,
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

let app: FastifyInstance;
let clock: FakeClock;
let owner: SeededOwner;
let admin: Client;
let listener: Listener;

beforeEach(async () => {
  await resetDb();
  ({ app, clock } = await makeApp());
  owner = await seedOwner();
  admin = await loginFull(app, owner, clock);
  listener = await startAgentListener(app);
});
afterEach(async () => {
  await listener.close();
});

const json = <T>(r: { json: () => unknown }) => r.json() as T;
const DOCS = { id: 'docs', kind: 'files', label: 'Documents', available: true, freeBytes: 1000 };

async function enrollment(name = 'NAS du salon') {
  const res = await admin.call('POST', '/api/v1/agents/enrollment', { name });
  expect(res.statusCode).toBe(201);
  return json<EnrollmentCreated>(res);
}

/** Agent factice enrôlé, en ligne, déclarant la ressource « docs ». */
async function onlineAgent(name?: string): Promise<{ agent: FakeAgent; id: string }> {
  const created = await enrollment(name);
  const agent = await new FakeAgent(listener).prepare();
  const res = await agent.enroll(created.token);
  expect(res.status).toBe(201);
  expect((await agent.heartbeat([DOCS])).status).toBe(200);
  return { agent, id: created.agent.id };
}

async function folder(name = 'Dossier A', parentId?: string): Promise<string> {
  const res = await admin.call('POST', '/api/v1/folders', {
    template: 'generic',
    name,
    ...(parentId ? { parentId } : {}),
  });
  return json<FolderDetail>(res).id;
}

async function source(folderId: string, agentId: string, extra: object = {}): Promise<string> {
  const res = await admin.call('POST', `/api/v1/folders/${folderId}/sources`, {
    name: 'Documents du NAS',
    agentId,
    resourceId: 'docs',
    ...extra,
  });
  expect(res.statusCode).toBe(201);
  return json<FileSourceView>(res).id;
}

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** Page d'un navigateur : exécute `fn` pendant que l'agent factice répond aux ordres. */
async function withAnswers<T>(
  agent: FakeAgent,
  handler: (job: { kind: string; path: string; range?: string }) => Answer,
  fn: () => Promise<T>,
): Promise<T> {
  const stop = agent.serve(handler);
  try {
    return await fn();
  } finally {
    await stop();
  }
}

describe('enrôlement', () => {
  it('crée un jeton à usage unique, hashé en base, avec empreinte d’autorité et URL', async () => {
    const created = await enrollment();
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(created.agent).toMatchObject({
      name: 'NAS du salon',
      status: 'pending',
      compatible: true,
    });
    expect(created.consoleUrl).toBe('https://localhost:8443');
    expect(created.caSha256).toBe(listener.caSha256);
    const row = await db.agentEnrollment.findFirstOrThrow();
    expect(row.tokenHash).not.toContain(created.token);
    expect(JSON.stringify(await db.auditEvent.findMany())).not.toContain(created.token);
  });

  it('échange le jeton contre un certificat client de 90 jours portant l’identifiant de l’agent', async () => {
    const created = await enrollment();
    const agent = await new FakeAgent(listener).prepare();
    const res = await agent.enroll(created.token);
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json<{ agentId: string; certificate: string; expiresAt: string }>();
    expect(body.agentId).toBe(created.agent.id);
    const { X509Certificate } = await import('node:crypto');
    const cert = new X509Certificate(body.certificate);
    expect(cert.subject).toBe(`CN=${created.agent.id}`);
    // Le certificat client n'est jamais une autorité : la console impose les usages, pas la demande.
    expect(cert.ca).toBe(false);
    const days = (new Date(cert.validTo).getTime() - clock.now().getTime()) / 86_400_000;
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThan(91);
    const view = json<AgentView>(await admin.call('GET', `/api/v1/agents/${created.agent.id}`));
    expect(view.status).toBe('online');
    expect(view.version).toBe('1.0.0-test');
  });

  it('refuse un second usage, un jeton inconnu, expiré ou d’un agent révoqué (réponse uniforme)', async () => {
    const created = await enrollment();
    const a = await new FakeAgent(listener).prepare();
    expect((await a.enroll(created.token)).status).toBe(201);
    const b = await new FakeAgent(listener).prepare();
    const reused = await b.enroll(created.token);
    expect(reused.status).toBe(401);

    const unknown = await b.enroll('x'.repeat(43));
    expect(unknown.status).toBe(401);
    expect(unknown.body.toString()).not.toContain('expiré');
    expect(unknown.json<{ code: string }>().code).toBe(reused.json<{ code: string }>().code);

    const late = await enrollment('Trop tard');
    clock.advance(25 * 3_600_000);
    expect((await b.enroll(late.token)).status).toBe(401);

    clock.set(new Date('2026-12-05T10:00:00Z'));
    const revoked = await enrollment('Révoqué');
    await admin.call('POST', `/api/v1/agents/${revoked.agent.id}/revoke`);
    expect((await b.enroll(revoked.token)).status).toBe(401);
  });

  it('un jeton ne sert qu’une fois, même en parallèle', async () => {
    const created = await enrollment();
    const agents = await Promise.all([1, 2, 3].map(() => new FakeAgent(listener).prepare()));
    const results = await Promise.all(agents.map((a) => a.enroll(created.token)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 401)).toHaveLength(2);
  });

  it('refuse une demande de certificat illisible, falsifiée ou de mauvais type sans consommer le jeton', async () => {
    const created = await enrollment();
    const agent = await new FakeAgent(listener).prepare();
    expect((await agent.enroll(created.token, { csr: 'pas une demande' })).status).toBe(422);

    // Signature falsifiée : dernier octet de la signature modifié.
    const der = Buffer.from(agent.csrPem.replace(/-----[^-]+-----|\s/g, ''), 'base64');
    der[der.length - 1] = der[der.length - 1]! ^ 0xff;
    const forged = `-----BEGIN CERTIFICATE REQUEST-----\n${der.toString('base64')}\n-----END CERTIFICATE REQUEST-----\n`;
    expect((await agent.enroll(created.token, { csr: forged })).status).toBe(422);

    // Clé RSA : refusée (ECDSA P-256 exigé).
    const { generateKeyPairSync } = await import('node:crypto');
    const x509 = await import('@peculiar/x509');
    const rsa = await globalThis.crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );
    expect(generateKeyPairSync).toBeDefined();
    const rsaCsr = await x509.Pkcs10CertificateRequestGenerator.create({
      name: 'CN=rsa',
      keys: rsa,
      signingAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    });
    expect((await agent.enroll(created.token, { csr: rsaCsr.toString('pem') })).status).toBe(422);

    // Le jeton reste utilisable après des refus de CSR.
    expect((await agent.enroll(created.token)).status).toBe(201);
  });

  it('refuse un protocole incompatible et valide strictement le corps', async () => {
    const created = await enrollment();
    const agent = await new FakeAgent(listener).prepare();
    const res = await agent.enroll(created.token, { proto: 2 });
    expect(res.status).toBe(409);
    expect(res.json<{ code: string }>().code).toBe('agent_incompatible');
    expect((await agent.enroll('court')).status).toBe(422);
    expect((await agent.enroll(created.token, { extra: 1 })).status).toBe(422);
    expect((await agent.enroll(created.token, { proto: '1' })).status).toBe(422);
  });

  it('la création du jeton exige une session complète et une authentification récente', async () => {
    const anon = await app.inject({
      method: 'POST',
      url: '/api/v1/agents/enrollment',
      headers: { origin: 'http://localhost:4200' },
      payload: { name: 'X' },
    });
    expect([401, 403]).toContain(anon.statusCode);
    clock.advance(20 * 60_000);
    const stale = await admin.call('POST', '/api/v1/agents/enrollment', { name: 'X' });
    expect(stale.statusCode).toBe(403);
    expect(json<{ code: string }>(stale).code).toBe('reauth_required');
    expect((await admin.call('POST', '/api/v1/agents/enrollment', { name: '' })).statusCode).toBe(
      422,
    );
  });
});

describe('authentification mTLS, battement de cœur et renouvellement', () => {
  it('refuse toute route protégée sans certificat, avec un certificat d’une autre autorité ou révoqué', async () => {
    const { agent, id } = await onlineAgent();
    const foreign = await foreignIdentity();
    const calls: [string, string][] = [
      ['POST', '/agent/v1/heartbeat'],
      ['GET', '/agent/v1/poll?wait=0'],
      ['POST', '/agent/v1/renew'],
      ['POST', '/agent/v1/jobs/abc/result'],
    ];
    for (const [method, path] of calls) {
      const body = method === 'POST' ? { json: {} } : {};
      const none = await agent.request(method, path, { cert: 'none', ...body });
      expect(none.status, `${path} sans certificat`).toBe(401);
      const other = await agent.request(method, path, { cert: foreign, ...body });
      expect(other.status, `${path} autre autorité`).toBe(401);
    }
    expect((await agent.heartbeat([DOCS])).status).toBe(200);

    await admin.call('POST', `/api/v1/agents/${id}/revoke`);
    for (const [method, path] of calls) {
      const body = method === 'POST' ? { json: {} } : {};
      expect((await agent.request(method, path, body)).status, `${path} révoqué`).toBe(401);
    }
  });

  it('refuse un certificat expiré côté console même si le TLS l’accepte encore', async () => {
    const { agent } = await onlineAgent();
    clock.advance(91 * 86_400_000);
    expect((await agent.heartbeat([DOCS])).status).toBe(401);
  });

  it('enregistre version, santé et ressources ; retire les ressources disparues', async () => {
    const { agent, id } = await onlineAgent();
    const other = { id: 'photos', kind: 'files', label: 'Photos', available: false };
    const res = await agent.heartbeat([DOCS, other], {
      health: { uptimeSeconds: 12, os: 'linux' },
    });
    expect(res.json()).toMatchObject({ intervalSeconds: 30, renewCertificate: false });
    let view = json<AgentView>(await admin.call('GET', `/api/v1/agents/${id}`));
    expect(view.health).toEqual({ uptimeSeconds: 12, os: 'linux' });
    expect(view.resources.map((r) => [r.id, r.available, r.freeBytes])).toEqual([
      ['docs', true, 1000],
      ['photos', false, null],
    ]);
    await agent.heartbeat([{ ...DOCS, freeBytes: null, label: 'Docs bis' }]);
    view = json<AgentView>(await admin.call('GET', `/api/v1/agents/${id}`));
    expect(view.resources).toEqual([
      {
        id: 'docs',
        kind: 'files',
        label: 'Docs bis',
        available: true,
        freeBytes: null,
        disruptive: false,
      },
    ]);
  });

  it('refuse un battement invalide : champs inconnus, ressources en double, identifiant ou protocole', async () => {
    const { agent } = await onlineAgent();
    expect((await agent.heartbeat([DOCS, DOCS])).status).toBe(422);
    expect((await agent.heartbeat([{ ...DOCS, id: 'Docs/../etc' }])).status).toBe(422);
    expect((await agent.heartbeat([{ ...DOCS, kind: 'docker' }])).status).toBe(422);
    expect((await agent.heartbeat([DOCS], { extra: true })).status).toBe(422);
    const incompatible = await agent.heartbeat([DOCS], { proto: 2 });
    expect(incompatible.status).toBe(409);
    expect(incompatible.json<{ code: string }>().code).toBe('agent_incompatible');
  });

  it('un agent de protocole incompatible ne reçoit aucun ordre', async () => {
    const { agent, id } = await onlineAgent();
    await db.agent.update({ where: { id }, data: { proto: 2 } });
    expect((await agent.poll(0)).status).toBe(409);
    expect((await agent.result('x', {})).status).toBe(409);
    const view = json<AgentView>(await admin.call('GET', `/api/v1/agents/${id}`));
    expect(view.compatible).toBe(false);
  });

  it('demande le renouvellement à l’approche de l’échéance ; l’ancien certificat devient invalide', async () => {
    const { agent, id } = await onlineAgent();
    const previous = agent.certPem;
    const previousKey = agent.keyPem;
    // L'échéance proche est simulée en base : avancer l'horloge rendrait le certificat neuf « futur » pour TLS.
    await db.agent.update({
      where: { id },
      data: { certExpiresAt: new Date(clock.now().getTime() + 10 * 86_400_000) },
    });
    const beat = await agent.heartbeat([DOCS]);
    expect(beat.json<{ renewCertificate: boolean }>().renewCertificate).toBe(true);

    const renewing = await new FakeAgent(listener).prepare();
    renewing.certPem = agent.certPem;
    const keyForRenew = renewing.keyPem; // nouvelle clé : la clé privée ne quitte jamais l'agent
    const res = await agent.request('POST', '/agent/v1/renew', { json: { csr: renewing.csrPem } });
    expect(res.status).toBe(200);
    const fresh = res.json<{ certificate: string }>().certificate;
    expect(fresh).not.toBe(previous);

    // L'ancien certificat est refusé immédiatement ; le nouveau fonctionne avec la nouvelle clé.
    expect(
      (
        await agent.request('POST', '/agent/v1/heartbeat', {
          cert: { cert: previous, key: previousKey },
          json: { version: '1', proto: 1, resources: [] },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await agent.request('POST', '/agent/v1/heartbeat', {
          cert: { cert: fresh, key: keyForRenew },
          json: { version: '1', proto: 1, resources: [DOCS] },
        })
      ).status,
    ).toBe(200);
    expect(
      (await agent.request('POST', '/agent/v1/renew', { cert: 'none', json: { csr: 'x' } })).status,
    ).toBe(401);
    expect(id).toBeTruthy();
  });

  it('refuse le renouvellement avec une demande invalide', async () => {
    const { agent } = await onlineAgent();
    expect(
      (await agent.request('POST', '/agent/v1/renew', { json: { csr: 'n’importe quoi' } })).status,
    ).toBe(422);
    expect((await agent.request('POST', '/agent/v1/renew', { json: {} })).status).toBe(422);
  });

  it('long-polling : borne l’attente et ne perd aucun ordre quand l’agent se déconnecte', async () => {
    const { agent, id } = await onlineAgent();
    expect((await agent.poll(31)).status).toBe(422);
    expect((await agent.poll(0)).json<{ jobs: unknown[] }>().jobs).toEqual([]);

    const ac = new AbortController();
    const dropped = agent.poll(25, ac.signal).catch(() => null);
    await new Promise((r) => setTimeout(r, 100));
    ac.abort();
    await dropped;
    await new Promise((r) => setTimeout(r, 100));

    const folderId = await folder();
    const sid = await source(folderId, id);
    const pending = admin.call('GET', `/api/v1/sources/${sid}/list`);
    await new Promise((r) => setTimeout(r, 100));
    const jobs = (await agent.poll(5)).json<{ jobs: { id: string; kind: string }[] }>().jobs;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.kind).toBe('fs.list');
    await agent.result(jobs[0]!.id, { body: JSON.stringify({ entries: [], truncated: false }) });
    expect((await pending).statusCode).toBe(200);
  });
});

describe('résultats des ordres', () => {
  async function pendingJob() {
    const { agent, id } = await onlineAgent();
    const folderId = await folder();
    const sid = await source(folderId, id);
    const call = admin.call('GET', `/api/v1/sources/${sid}/list`);
    await new Promise((r) => setTimeout(r, 80));
    const job = (await agent.poll(5)).json<{ jobs: { id: string }[] }>().jobs[0]!;
    return { agent, id, sid, call, job };
  }

  it('refuse un résultat inconnu, rejoué ou destiné à un autre agent', async () => {
    const { agent, call, job } = await pendingJob();
    const intruder = await onlineAgent('Autre agent');
    expect((await intruder.agent.result(job.id, { body: '{}' })).status).toBe(404);
    expect((await agent.result('inconnu', {})).status).toBe(404);
    expect((await agent.result(job.id, { body: '{"entries":[]}' })).status).toBe(204);
    expect((await agent.result(job.id, { body: '{"entries":[]}' })).status).toBe(404);
    expect((await call).statusCode).toBe(200);
  });

  it('refuse un état ou des métadonnées invalides (le corps est jeté)', async () => {
    const { agent, call, job } = await pendingJob();
    const post = (headers: Record<string, string>) =>
      agent.request('POST', `/agent/v1/jobs/${job.id}/result`, {
        headers: { 'content-type': 'application/octet-stream', ...headers },
        body: Buffer.from('données'),
      });
    expect((await post({})).status).toBe(422);
    expect((await post({ 'x-relais-status': 'Pas Un Code!' })).status).toBe(422);
    expect((await post({ 'x-relais-status': 'ok', 'x-relais-meta': '!!!' })).status).toBe(422);
    expect(
      (
        await post({
          'x-relais-status': 'ok',
          'x-relais-meta': Buffer.from('[1]').toString('base64'),
        })
      ).status,
    ).toBe(422);
    expect(
      (await post({ 'x-relais-status': 'ok', 'x-relais-meta': 'A'.repeat(13000) })).status,
    ).toBe(422);
    // L'ordre reste en attente : un résultat valide est encore accepté.
    expect((await agent.result(job.id, { body: '{"entries":[]}' })).status).toBe(204);
    expect((await call).statusCode).toBe(200);
  });

  it('accepte un résultat sans corps (fichier vide)', async () => {
    const { agent, call, job } = await pendingJob();
    const res = await agent.request('POST', `/agent/v1/jobs/${job.id}/result`, {
      headers: { 'x-relais-status': 'ok' },
    });
    expect(res.status).toBe(204);
    expect((await call).statusCode).toBe(502); // une liste vide de contenu n'est pas du JSON valide
  });
});

describe('administration des agents', () => {
  it('liste, détaille et refuse sans session', async () => {
    const { id } = await onlineAgent();
    const list = json<{ agents: AgentView[] }>(await admin.call('GET', '/api/v1/agents'));
    expect(list.agents.map((a) => a.id)).toEqual([id]);
    expect(list.agents[0]!.resources[0]).toMatchObject({ id: 'docs', label: 'Documents' });
    expect((await admin.call('GET', '/api/v1/agents/inconnu')).statusCode).toBe(404);
    for (const [method, url] of [
      ['GET', '/api/v1/agents'],
      ['GET', `/api/v1/agents/${id}`],
      ['POST', `/api/v1/agents/${id}/revoke`],
      ['DELETE', `/api/v1/agents/${id}`],
    ] as const) {
      const res = await app.inject({ method, url, headers: { origin: 'http://localhost:4200' } });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it('révoque (une seule fois, réauthentification exigée) puis supprime sous conditions', async () => {
    const { id } = await onlineAgent();
    expect((await admin.call('DELETE', `/api/v1/agents/${id}`)).statusCode).toBe(409);
    expect((await admin.call('POST', '/api/v1/agents/inconnu/revoke')).statusCode).toBe(404);

    const folderId = await folder();
    await source(folderId, id);
    const revoked = await admin.call('POST', `/api/v1/agents/${id}/revoke`);
    expect(json<AgentView>(revoked).status).toBe('revoked');
    const again = await admin.call('POST', `/api/v1/agents/${id}/revoke`);
    expect(again.statusCode).toBe(409);
    expect(json<{ code: string }>(again).code).toBe('already_revoked');

    const used = await admin.call('DELETE', `/api/v1/agents/${id}`);
    expect(json<{ code: string }>(used).code).toBe('agent_in_use');
    const sources = json<{ sources: FileSourceView[] }>(
      await admin.call('GET', `/api/v1/folders/${folderId}/sources`),
    ).sources;
    expect(sources[0]!.agentStatus).toBe('revoked');
    await admin.call('DELETE', `/api/v1/sources/${sources[0]!.id}`);
    expect((await admin.call('DELETE', `/api/v1/agents/${id}`)).statusCode).toBe(204);
    expect((await admin.call('DELETE', `/api/v1/agents/${id}`)).statusCode).toBe(404);

    // Un agent jamais enrôlé peut être supprimé directement.
    const pending = await enrollment('Jamais enrôlé');
    expect((await admin.call('DELETE', `/api/v1/agents/${pending.agent.id}`)).statusCode).toBe(204);
  });

  it('exige une authentification récente pour révoquer et supprimer', async () => {
    const { id } = await onlineAgent();
    clock.advance(20 * 60_000);
    for (const [method, url] of [
      ['POST', `/api/v1/agents/${id}/revoke`],
      ['DELETE', `/api/v1/agents/${id}`],
    ] as const) {
      const res = await admin.call(method, url);
      expect(res.statusCode).toBe(403);
      expect(json<{ code: string }>(res).code).toBe('reauth_required');
    }
  });

  it('journalise création, enrôlement, révocation et suppression sans secret', async () => {
    const created = await enrollment();
    const agent = await new FakeAgent(listener).prepare();
    await agent.enroll(created.token);
    await admin.call('POST', `/api/v1/agents/${created.agent.id}/revoke`);
    await admin.call('DELETE', `/api/v1/agents/${created.agent.id}`);
    const events = await db.auditEvent.findMany({ orderBy: { at: 'asc' } });
    const types = events.map((e) => e.type).filter((t) => t.startsWith('agent.'));
    expect(types).toEqual([
      'agent.enrollment_created',
      'agent.enrolled',
      'agent.revoked',
      'agent.deleted',
    ]);
    const dump = JSON.stringify(events);
    expect(dump).not.toContain(created.token);
    expect(dump).not.toContain('BEGIN');
  });

  it('la révocation interrompt aussitôt les ordres en cours', async () => {
    const { id } = await onlineAgent();
    const folderId = await folder();
    const sid = await source(folderId, id);
    const pending = admin.call('GET', `/api/v1/sources/${sid}/list`);
    await new Promise((r) => setTimeout(r, 80));
    await admin.call('POST', `/api/v1/agents/${id}/revoke`);
    const res = await pending;
    expect(res.statusCode).toBe(503);
    expect(json<{ code: string }>(res).code).toBe('agent_unavailable');
  });
});

describe('sources de fichiers', () => {
  it('crée, renomme, borne et supprime une source ; contrôle l’agent, la ressource et le sous-chemin', async () => {
    const { id } = await onlineAgent();
    const folderId = await folder();
    const base = `/api/v1/folders/${folderId}/sources`;
    const body = { name: 'Docs', agentId: id, resourceId: 'docs' };
    expect((await admin.call('POST', base, { ...body, agentId: 'inconnu' })).statusCode).toBe(422);
    expect((await admin.call('POST', base, { ...body, resourceId: 'etc' })).statusCode).toBe(422);
    expect((await admin.call('POST', base, { ...body, subPath: '../x' })).statusCode).toBe(422);
    expect((await admin.call('POST', base, { ...body, extra: 1 })).statusCode).toBe(422);
    expect((await admin.call('POST', '/api/v1/folders/inconnu/sources', body)).statusCode).toBe(
      404,
    );

    const created = json<FileSourceView>(
      await admin.call('POST', base, { ...body, subPath: 'a//b/./c/' }),
    );
    expect(created).toMatchObject({
      name: 'Docs',
      subPath: 'a/b/c',
      agentName: 'NAS du salon',
      resourceLabel: 'Documents',
      agentStatus: 'online',
    });
    const patched = json<FileSourceView>(
      await admin.call('PATCH', `/api/v1/sources/${created.id}`, {
        name: ' Renommée ',
        subPath: '',
      }),
    );
    expect(patched).toMatchObject({ name: 'Renommée', subPath: '' });
    expect(
      json<FileSourceView>(
        await admin.call('PATCH', `/api/v1/sources/${created.id}`, { name: 'Seul le nom' }),
      ).subPath,
    ).toBe('');
    expect(
      (await admin.call('PATCH', `/api/v1/sources/${created.id}`, { subPath: '..' })).statusCode,
    ).toBe(422);
    expect((await admin.call('PATCH', `/api/v1/sources/${created.id}`, {})).statusCode).toBe(422);
    expect((await admin.call('PATCH', '/api/v1/sources/inconnue', { name: 'x' })).statusCode).toBe(
      404,
    );
    expect((await admin.call('DELETE', `/api/v1/sources/${created.id}`)).statusCode).toBe(204);
    expect((await admin.call('DELETE', `/api/v1/sources/${created.id}`)).statusCode).toBe(404);
    expect(json<{ sources: unknown[] }>(await admin.call('GET', base)).sources).toEqual([]);
    expect((await admin.call('GET', '/api/v1/folders/inconnu/sources')).statusCode).toBe(404);
  });

  it('les sources suivent la suppression du dossier ; l’agent révoqué ne peut plus être ciblé', async () => {
    const { id } = await onlineAgent();
    const folderId = await folder();
    await source(folderId, id);
    await admin.call('POST', `/api/v1/agents/${id}/revoke`);
    const res = await admin.call('POST', `/api/v1/folders/${folderId}/sources`, {
      name: 'x',
      agentId: id,
      resourceId: 'docs',
    });
    expect(res.statusCode).toBe(422);
    await db.folder.delete({ where: { id: folderId } });
    expect(await db.fileSource.count()).toBe(0);
  });

  it('sans session administrateur : refus partout (mutations et lectures)', async () => {
    const { id } = await onlineAgent();
    const folderId = await folder();
    const sid = await source(folderId, id);
    const calls: [string, string, object?][] = [
      ['GET', `/api/v1/folders/${folderId}/sources`],
      [
        'POST',
        `/api/v1/folders/${folderId}/sources`,
        { name: 'x', agentId: id, resourceId: 'docs' },
      ],
      ['PATCH', `/api/v1/sources/${sid}`, { name: 'x' }],
      ['DELETE', `/api/v1/sources/${sid}`],
      ['GET', `/api/v1/sources/${sid}/list`],
      ['GET', `/api/v1/sources/${sid}/content?path=notes.txt`],
      ['GET', `/api/v1/sources/${sid}/thumb?path=a.png`],
    ];
    for (const [method, url, payload] of calls) {
      const res = await app.inject({
        method: method as 'GET',
        url,
        headers: { origin: 'http://localhost:4200' },
        ...(payload ? { payload } : {}),
      });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });
});

describe('navigation, lecture et miniatures (réponses de l’agent)', () => {
  async function ready() {
    const { agent, id } = await onlineAgent();
    const folderId = await folder();
    const sid = await source(folderId, id, { subPath: 'base' });
    return { agent, id, folderId, sid };
  }

  it('liste : applique le sous-chemin déclaré, filtre les noms douteux et déduit les types côté console', async () => {
    const { agent, sid } = await ready();
    const entries = [
      { name: 'rapport.pdf', type: 'file', size: 10, modifiedAt: 1_700_000_000_000, sniffOk: true },
      { name: 'faux.pdf', type: 'file', size: 5, modifiedAt: 1, sniffOk: false },
      { name: 'photo.JPG', type: 'file', size: 7, modifiedAt: 2, sniffOk: true },
      { name: 'archive.zip', type: 'file', size: 99, modifiedAt: 3, sniffOk: true },
      { name: 'dossier', type: 'dir', size: 5, modifiedAt: 4 },
      { name: '../evasion', type: 'file', size: 1, modifiedAt: 1, sniffOk: true },
      { name: 'a\\b', type: 'file', size: 1, modifiedAt: 1 },
      { name: '..', type: 'dir', size: 0, modifiedAt: 1 },
      { name: '', type: 'file', size: 1, modifiedAt: 1 },
      { name: 'négatif.txt', type: 'file', size: -4, modifiedAt: 'x' },
    ];
    const listing = await withAnswers(
      agent,
      () => ({ body: JSON.stringify({ entries, truncated: true }) }),
      async () =>
        json<RemoteListing>(
          await admin.call('GET', `/api/v1/sources/${sid}/list?path=sous//dossier/`),
        ),
    );
    expect(agent.seen[0]).toMatchObject({
      kind: 'fs.list',
      resourceId: 'docs',
      path: 'base/sous/dossier',
    });
    expect(listing.path).toBe('sous/dossier');
    expect(listing.truncated).toBe(true);
    expect(listing.entries.map((e) => e.name)).toEqual([
      'rapport.pdf',
      'faux.pdf',
      'photo.JPG',
      'archive.zip',
      'dossier',
      'négatif.txt',
    ]);
    const by = Object.fromEntries(listing.entries.map((e) => [e.name, e]));
    expect(by['rapport.pdf']).toMatchObject({
      type: 'file',
      mimeType: 'application/pdf',
      previewable: true,
      thumbnail: false,
    });
    expect(by['faux.pdf']).toMatchObject({ previewable: false });
    expect(by['photo.JPG']).toMatchObject({
      mimeType: 'image/jpeg',
      previewable: true,
      thumbnail: true,
    });
    expect(by['archive.zip']).toMatchObject({
      mimeType: 'application/octet-stream',
      previewable: false,
    });
    expect(by['dossier']).toMatchObject({ type: 'dir', size: 0, mimeType: 'inode/directory' });
    expect(by['négatif.txt']).toMatchObject({ size: 0 });
  });

  it('liste : refuse un chemin invalide sans solliciter l’agent et rejette les réponses incohérentes', async () => {
    const { agent, sid } = await ready();
    for (const path of ['..', 'a/../../b', 'a/..', `a${String.fromCharCode(92)}b`, 'nul\u0000']) {
      const res = await admin.call(
        'GET',
        `/api/v1/sources/${sid}/list?path=${encodeURIComponent(path)}`,
      );
      expect(res.statusCode, path).toBe(422);
    }
    expect(agent.seen).toHaveLength(0);
    expect(
      (await admin.call('GET', `/api/v1/sources/${sid}/list?path=${'a'.repeat(1025)}`)).statusCode,
    ).toBe(422);
    expect((await admin.call('GET', `/api/v1/sources/${sid}/list?inconnu=1`)).statusCode).toBe(422);
    expect((await admin.call('GET', '/api/v1/sources/inconnue/list')).statusCode).toBe(404);

    const stop = agent.serve(() => ({ body: 'pas du json' }));
    expect((await admin.call('GET', `/api/v1/sources/${sid}/list`)).statusCode).toBe(502);
    await stop();
    const big = agent.serve(() => ({ body: Buffer.alloc(2 * 1024 * 1024 + 10, 0x20) }));
    expect((await admin.call('GET', `/api/v1/sources/${sid}/list`)).statusCode).toBe(502);
    await big();
    const odd = agent.serve(() => ({ body: JSON.stringify({ entries: 'oups' }) }));
    const res = await admin.call('GET', `/api/v1/sources/${sid}/list`);
    await odd();
    expect(json<RemoteListing>(res).entries).toEqual([]);
  });

  it('traduit les codes de l’agent en erreurs HTTP stables, sans détail du serveur cible', async () => {
    const { agent, sid } = await ready();
    const map: [string, number, string][] = [
      ['not_found', 404, 'not_found'],
      ['forbidden_path', 404, 'not_found'],
      ['not_regular', 404, 'not_found'],
      ['range_not_satisfiable', 416, 'range_not_satisfiable'],
      ['too_large', 413, 'too_large'],
      ['resource_unavailable', 503, 'agent_unavailable'],
      ['agent_unavailable', 503, 'agent_unavailable'],
      ['timeout', 504, 'agent_timeout'],
      ['internal', 502, 'agent_error'],
      ['code_inconnu', 502, 'agent_error'],
    ];
    let code = '';
    const stop = agent.serve(() => ({ status: code }));
    for (const [agentCode, status, expected] of map) {
      code = agentCode;
      const res = await admin.call('GET', `/api/v1/sources/${sid}/content?path=notes.txt`);
      expect(res.statusCode, agentCode).toBe(status);
      expect(json<{ code: string }>(res).code).toBe(expected);
      expect(res.body).not.toContain('/srv');
    }
    await stop();
  });

  it('lit un fichier entier ou une plage ; en-têtes de contenu non fiable ; audit du téléchargement', async () => {
    const { agent, sid } = await ready();
    const stop = agent.serve((job) =>
      job.range
        ? { meta: { size: 10, start: 2, end: 4, partial: true, sniffOk: true }, body: '234' }
        : {
            meta: { size: 10, start: 0, end: 9, partial: false, sniffOk: true },
            body: '0123456789',
          },
    );
    const full = await admin.call('GET', `/api/v1/sources/${sid}/content?path=notes.txt`);
    expect(full.statusCode).toBe(200);
    expect(full.body).toBe('0123456789');
    expect(full.headers).toMatchObject({
      'content-type': 'application/octet-stream',
      'content-length': '10',
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    });
    expect(String(full.headers['content-disposition'])).toContain(
      "attachment; filename*=UTF-8''notes.txt",
    );

    const part = await admin.call(
      'GET',
      `/api/v1/sources/${sid}/content?path=notes.txt`,
      undefined,
      { range: 'bytes=2-4' },
    );
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe('234');
    expect(part.headers['content-range']).toBe('bytes 2-4/10');
    expect(agent.seen.at(-1)).toMatchObject({
      kind: 'fs.read',
      path: 'base/notes.txt',
      range: 'bytes=2-4',
    });

    for (const bad of ['bytes=0-1,3-4', 'octets=1-2', 'bytes=a-b', 'bytes=-']) {
      const res = await admin.call(
        'GET',
        `/api/v1/sources/${sid}/content?path=notes.txt`,
        undefined,
        { range: bad },
      );
      expect(res.statusCode, bad).toBe(416);
    }
    expect((await admin.call('GET', `/api/v1/sources/${sid}/content`)).statusCode).toBe(422);
    expect((await admin.call('GET', `/api/v1/sources/${sid}/content?path=..%2Fx`)).statusCode).toBe(
      422,
    );
    await stop();
    const events = await db.auditEvent.findMany({ where: { type: 'source.download' } });
    expect(events).toHaveLength(1); // la lecture d'une plage intermédiaire n'est pas comptée
  });

  it('aperçu en ligne seulement si l’extension ET la signature le permettent ; texte en UTF-8', async () => {
    const { agent, sid } = await ready();
    let sniff = true;
    const stop = agent.serve(() => ({
      meta: { size: 3, start: 0, end: 2, partial: false, sniffOk: sniff },
      body: 'abc',
    }));
    const get = (path: string) =>
      admin.call('GET', `/api/v1/sources/${sid}/content?path=${path}&inline=1`);
    const pdf = await get('a.pdf');
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(String(pdf.headers['content-disposition'])).toMatch(/^inline/);
    expect(String(pdf.headers['content-security-policy'])).toContain("frame-ancestors 'self'");
    expect((await get('a.txt')).headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(String((await get('a.zip')).headers['content-disposition'])).toMatch(/^attachment/);
    sniff = false;
    const fake = await get('faux.pdf');
    expect(String(fake.headers['content-disposition'])).toMatch(/^attachment/);
    expect(fake.headers['content-type']).toBe('application/octet-stream');
    await stop();
  });

  it('rejette les métadonnées incohérentes de l’agent et accepte un fichier vide', async () => {
    const { agent, sid } = await ready();
    let meta: Record<string, unknown> = {};
    const stop = agent.serve(() => ({ meta, body: 'abc' }));
    const bad: Record<string, unknown>[] = [
      {},
      { size: 'x', start: 0, end: 0 },
      { size: 3, start: -1, end: 1 },
      { size: 3, start: 2, end: 1 },
      { size: 3, start: 0, end: 3 },
      { size: -1, start: 0, end: -1 },
      { size: 0, start: 0, end: 0 },
      { size: 1.5, start: 0, end: 1 },
    ];
    for (const m of bad) {
      meta = m;
      expect(
        (await admin.call('GET', `/api/v1/sources/${sid}/content?path=a.txt`)).statusCode,
        JSON.stringify(m),
      ).toBe(502);
    }
    meta = { size: 0, start: 0, end: -1, partial: false, sniffOk: true };
    const empty = await admin.call('GET', `/api/v1/sources/${sid}/content?path=vide.txt`);
    await stop();
    expect(empty.statusCode).toBe(200);
    expect(empty.headers['content-length']).toBe('0');
  });

  it('miniatures : images décodables seulement, JPEG, jamais mises en cache', async () => {
    const { agent, sid } = await ready();
    const stop = agent.serve(() => ({ body: png }));
    const ok = await admin.call('GET', `/api/v1/sources/${sid}/thumb?path=photos%2Fa.PNG`);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers).toMatchObject({
      'content-type': 'image/jpeg',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(agent.seen.at(-1)).toMatchObject({ kind: 'fs.thumb', path: 'base/photos/a.PNG' });
    const count = agent.seen.length;
    const txt = await admin.call('GET', `/api/v1/sources/${sid}/thumb?path=notes.txt`);
    expect(txt.statusCode).toBe(409);
    expect(json<{ code: string }>(txt).code).toBe('not_an_image');
    expect(
      (await admin.call('GET', `/api/v1/sources/${sid}/thumb?path=sans-extension`)).statusCode,
    ).toBe(409);
    expect(agent.seen).toHaveLength(count);
    await stop();
  });

  it('agent hors ligne : indisponibilité claire avec la dernière activité, sans attente', async () => {
    const { sid } = await ready();
    clock.advance(95_000);
    const started = Date.now();
    for (const url of [
      `/api/v1/sources/${sid}/list`,
      `/api/v1/sources/${sid}/content?path=a.txt`,
      `/api/v1/sources/${sid}/thumb?path=a.png`,
    ]) {
      const res = await admin.call('GET', url);
      expect(res.statusCode, url).toBe(503);
      expect(json<{ code: string; message: string }>(res)).toMatchObject({
        code: 'agent_unavailable',
      });
      expect(json<{ message: string }>(res).message).toContain('NAS du salon');
    }
    expect(Date.now() - started).toBeLessThan(2000);
    const folderSources = json<{ sources: FileSourceView[] }>(
      await admin.call(
        'GET',
        `/api/v1/folders/${(await db.fileSource.findFirstOrThrow()).folderId}/sources`,
      ),
    );
    expect(folderSources.sources[0]!.agentStatus).toBe('offline');
  });

  it('un agent qui ne répond pas dans le délai est signalé (ordre expiré)', async () => {
    const { sid } = await ready();
    const rt = app.agentsRuntime;
    const real = rt.broker.submit.bind(rt.broker);
    rt.broker.submit = (a, s, _t, sig) => real(a, s, 50, sig);
    const res = await admin.call('GET', `/api/v1/sources/${sid}/list`);
    rt.broker.submit = real;
    expect(res.statusCode).toBe(504);
    expect(json<{ code: string }>(res).code).toBe('agent_timeout');
  });
});

describe('écoute des agents : erreurs et limites', () => {
  it('répond de façon uniforme et sans détail interne aux requêtes invalides', async () => {
    const { agent } = await onlineAgent();
    const send = (contentType: string, body: string) =>
      agent.request('POST', '/agent/v1/heartbeat', {
        headers: { 'content-type': contentType },
        body: Buffer.from(body),
      });
    expect((await send('text/plain', 'x')).status).toBe(415);
    expect((await send('application/json', '{pas du json')).status).toBe(400);
    const unknown = await agent.request('GET', '/agent/v1/inconnu');
    expect(unknown.status).toBe(404);
    expect(unknown.json<{ code: string }>().code).toBe('not_found');
    // Aucune route d'administration n'est exposée sur l'écoute des agents.
    expect((await agent.request('GET', '/api/v1/agents')).status).toBe(404);
    expect((await agent.request('GET', '/health')).status).toBe(404);
  });

  it('une erreur interne ne révèle aucun détail', async () => {
    const { agent } = await onlineAgent();
    const spy = vi
      .spyOn(app.agentsRuntime.agents, 'heartbeat')
      .mockRejectedValueOnce(new Error('panne /srv/secret'));
    const res = await agent.heartbeat([DOCS]);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(res.body.toString()).not.toContain('secret');
    expect(res.json<{ code: string }>().code).toBe('internal_error');
  });

  it('limite les tentatives d’enrôlement par adresse', async () => {
    await listener.close();
    listener = await startAgentListener(app, { enrollRateLimit: 2 });
    const agent = await new FakeAgent(listener).prepare();
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await agent.enroll(`${i}`.repeat(43))).status);
    expect(statuses).toEqual([401, 401, 429]);
  });

  it('long-polling sans durée : attente par défaut, interrompue proprement par la déconnexion', async () => {
    const { agent } = await onlineAgent();
    const ac = new AbortController();
    const pending = agent.request('GET', '/agent/v1/poll', { signal: ac.signal }).catch(() => null);
    await new Promise((r) => setTimeout(r, 150));
    ac.abort();
    await pending;
    expect((await agent.poll(0)).status).toBe(200);
  });
});

describe('sources : cas limites', () => {
  async function ready() {
    const { agent, id } = await onlineAgent();
    const folderId = await folder();
    return { agent, id, folderId, sid: await source(folderId, id) };
  }

  it('modifie le seul sous-chemin ; ressource retirée ou agent jamais vu : repli lisible', async () => {
    const { agent, id, folderId, sid } = await ready();
    const patched = json<FileSourceView>(
      await admin.call('PATCH', `/api/v1/sources/${sid}`, { subPath: 'a/b' }),
    );
    expect(patched).toMatchObject({ name: 'Documents du NAS', subPath: 'a/b' });

    await agent.heartbeat([]); // la politique locale a retiré la ressource
    let listed = json<{ sources: FileSourceView[] }>(
      await admin.call('GET', `/api/v1/folders/${folderId}/sources`),
    );
    expect(listed.sources[0]!.resourceLabel).toBe('docs');

    await db.agent.update({ where: { id }, data: { lastSeenAt: null } });
    listed = json<{ sources: FileSourceView[] }>(
      await admin.call('GET', `/api/v1/folders/${folderId}/sources`),
    );
    expect(listed.sources[0]).toMatchObject({ lastSeenAt: null, agentStatus: 'offline' });
    const res = await admin.call('GET', `/api/v1/sources/${sid}/list`);
    expect(res.statusCode).toBe(503);
    expect(json<{ message: string }>(res).message).toContain('jamais');
  });

  it('ignore les entrées sans nom exploitable et les miniatures sans chemin', async () => {
    const { agent, sid } = await ready();
    const stop = agent.serve(() => ({
      body: JSON.stringify({
        entries: [
          { name: 42, type: 'file' },
          { name: 'ok.txt', type: 'file', size: 1, modifiedAt: 0 },
        ],
      }),
    }));
    const listing = json<RemoteListing>(await admin.call('GET', `/api/v1/sources/${sid}/list`));
    await stop();
    expect(listing.entries.map((e) => e.name)).toEqual(['ok.txt']);
    expect((await admin.call('GET', `/api/v1/sources/${sid}/thumb`)).statusCode).toBe(409);
  });
});
