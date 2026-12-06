import 'reflect-metadata';
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { X509Certificate, createHash, webcrypto } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';
import * as x509 from '@peculiar/x509';
import type { FastifyInstance } from 'fastify';
import { buildAgentServer } from '../src/modules/agents/presentation/agent-server.js';

const run = promisify(execFile);
const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;

/** Écoute mTLS des agents sur un port éphémère, adossée aux services de l'application de test. */
export async function startAgentListener(
  app: FastifyInstance,
  opts: { enrollRateLimit?: number } = {},
) {
  const rt = app.agentsRuntime;
  const server = await buildAgentServer({
    agents: rt.agents,
    broker: rt.broker,
    tls: await rt.tls(),
    logLevel: 'silent',
    enrollRateLimit: opts.enrollRateLimit ?? 1000,
    blocked: () => app.systemRuntime.system.safeMode(),
  });
  await server.listen({ host: '127.0.0.1', port: 0 });
  const port = (server.server.address() as AddressInfo).port;
  const tls = await rt.tls();
  return {
    server,
    port,
    url: `https://127.0.0.1:${port}`,
    caPem: tls.caCertPem,
    caSha256: tls.caSha256,
    close: () => server.close(),
  };
}
export type Listener = Awaited<ReturnType<typeof startAgentListener>>;

const pem = (der: ArrayBuffer, label: string) =>
  `-----BEGIN ${label}-----\n${Buffer.from(der)
    .toString('base64')
    .replace(/(.{64})/g, '$1\n')
    .replace(/\n$/, '')}\n-----END ${label}-----\n`;

export interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  json: <T = Record<string, unknown>>() => T;
}

export interface JobSeen {
  id: string;
  kind: string;
  resourceId: string;
  path: string;
  range?: string;
  expiresAt: string;
}
export interface Answer {
  status?: string;
  meta?: Record<string, unknown>;
  body?: Buffer | string;
}

/** Agent factice (protocole réel, clé et CSR réels) : permet de tester tous les refus sans binaire Go. */
export class FakeAgent {
  keyPem = '';
  certPem = '';
  csrPem = '';
  private serving = false;
  seen: JobSeen[] = [];

  constructor(readonly listener: Listener) {}

  static async keys() {
    const keys = (await webcrypto.subtle.generateKey(ALG, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const pkcs8 = await webcrypto.subtle.exportKey('pkcs8', keys.privateKey);
    return { keys, keyPem: pem(pkcs8, 'PRIVATE KEY') };
  }

  /** Génère clé + CSR (ECDSA P-256 par défaut). */
  async prepare(): Promise<this> {
    const { keys, keyPem } = await FakeAgent.keys();
    this.keyPem = keyPem;
    const csr = await x509.Pkcs10CertificateRequestGenerator.create({
      name: 'CN=agent-de-test',
      keys,
      signingAlgorithm: ALG,
    });
    this.csrPem = csr.toString('pem');
    return this;
  }

  request(
    method: string,
    path: string,
    opts: {
      json?: unknown;
      body?: Buffer | Readable;
      headers?: Record<string, string>;
      cert?: { cert: string; key: string } | 'own' | 'none';
      signal?: AbortSignal;
    } = {},
  ): Promise<Reply> {
    const cert = opts.cert ?? 'own';
    const material =
      cert === 'own' ? { cert: this.certPem, key: this.keyPem } : cert === 'none' ? {} : cert;
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    let payload: Buffer | undefined;
    if (opts.json !== undefined) {
      payload = Buffer.from(JSON.stringify(opts.json));
      headers['content-type'] = 'application/json';
    }
    return new Promise<Reply>((resolveReply, reject) => {
      const req = https.request(
        {
          host: '127.0.0.1',
          port: this.listener.port,
          method,
          path,
          ca: this.listener.caPem,
          headers,
          signal: opts.signal,
          ...material,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const body = Buffer.concat(chunks);
            resolveReply({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body,
              json: <T>() => JSON.parse(body.toString('utf8') || '{}') as T,
            });
          });
        },
      );
      req.on('error', reject);
      if (opts.body && 'pipe' in opts.body) opts.body.pipe(req);
      else req.end(payload ?? opts.body);
    });
  }

  /** Enrôlement réel avec un jeton ; mémorise le certificat obtenu. */
  async enroll(token: string, overrides: Record<string, unknown> = {}): Promise<Reply> {
    const res = await this.request('POST', '/agent/v1/enroll', {
      cert: 'none',
      json: { token, csr: this.csrPem, version: '1.0.0-test', proto: 1, ...overrides },
    });
    if (res.status === 201) this.certPem = res.json<{ certificate: string }>().certificate;
    return res;
  }

  heartbeat(resources: unknown[] = [], extra: Record<string, unknown> = {}) {
    return this.request('POST', '/agent/v1/heartbeat', {
      json: { version: '1.0.0-test', proto: 1, resources, ...extra },
    });
  }

  poll(wait = 0, signal?: AbortSignal) {
    return this.request('GET', `/agent/v1/poll?wait=${wait}`, { signal });
  }

  result(jobId: string, a: Answer = {}) {
    const headers: Record<string, string> = {
      'content-type': 'application/octet-stream',
      'x-relais-status': a.status ?? 'ok',
    };
    if (a.meta) headers['x-relais-meta'] = Buffer.from(JSON.stringify(a.meta)).toString('base64');
    return this.request('POST', `/agent/v1/jobs/${jobId}/result`, {
      headers,
      body: Buffer.from(a.body ?? ''),
    });
  }

  get fingerprint(): string {
    return createHash('sha256').update(new X509Certificate(this.certPem).raw).digest('hex');
  }

  /** Répond aux ordres jusqu'à `stop()` (long-polling court) : `handler` décide de chaque réponse. */
  serve(handler: (job: JobSeen) => Answer | Promise<Answer>): () => Promise<void> {
    this.serving = true;
    const loop = (async () => {
      while (this.serving) {
        const res = await this.poll(1).catch(() => null);
        if (!res || res.status !== 200) {
          await new Promise((r) => setTimeout(r, 20));
          continue;
        }
        for (const job of res.json<{ jobs: JobSeen[] }>().jobs) {
          this.seen.push(job);
          // La console peut couper la connexion (réponse refusée) : l'agent factice continue d'écouter.
          await this.result(job.id, await handler(job)).catch(() => undefined);
        }
      }
    })();
    return async () => {
      this.serving = false;
      await loop;
    };
  }
}

/** Certificat client auto-signé par une AUTRE autorité : doit être refusé par l'écoute des agents. */
export async function foreignIdentity(): Promise<{ cert: string; key: string }> {
  const { keys, keyPem } = await FakeAgent.keys();
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: 'CN=intrus',
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 3_600_000),
    signingAlgorithm: ALG,
    keys,
    extensions: [new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.clientAuth], true)],
  });
  return { cert: cert.toString('pem'), key: keyPem };
}

// --- Binaire Go réel -------------------------------------------------------------------------------

const AGENT_DIR = resolve(import.meta.dirname, '../../agent');
let built: Promise<string> | undefined;

/** Compile l'agent Go une seule fois par exécution (toolchain Go requise : installée en CI). */
export function agentBinary(): Promise<string> {
  built ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), 'relais-agent-bin-'));
    const out = join(dir, process.platform === 'win32' ? 'relais-agent.exe' : 'relais-agent');
    await run(process.env['RELAIS_GO'] || 'go', ['build', '-o', out, './cmd/agent'], {
      cwd: AGENT_DIR,
      env: { ...process.env, CGO_ENABLED: '0' },
    });
    return out;
  })();
  return built;
}

/** La toolchain Go est-elle disponible ? (Obligatoire en CI ; les tests binaire sont ignorés ailleurs seulement.) */
export async function goAvailable(): Promise<boolean> {
  try {
    await run(process.env['RELAIS_GO'] || 'go', ['version']);
    return true;
  } catch {
    return false;
  }
}

export class AgentProcess {
  private child: ChildProcess | undefined;
  output = '';
  exited: Promise<number | null> | undefined;

  constructor(
    readonly bin: string,
    readonly args: string[],
    readonly env: Record<string, string> = {},
  ) {}

  start(): this {
    this.child = spawn(this.bin, this.args, {
      env: { ...process.env, ...this.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const collect = (d: Buffer) => (this.output += d.toString('utf8'));
    this.child.stdout?.on('data', collect);
    this.child.stderr?.on('data', collect);
    this.exited = new Promise((r) => this.child!.once('exit', (code) => r(code)));
    return this;
  }

  /** Exécute une commande courte (enroll, version…) et attend sa fin. */
  async runToEnd(): Promise<{ code: number | null; output: string }> {
    this.start();
    const code = await this.exited!;
    return { code, output: this.output };
  }

  async stop(): Promise<void> {
    if (!this.child || this.child.exitCode !== null) return;
    this.child.kill('SIGKILL');
    await this.exited;
  }
}

export interface AgentWorkspace {
  dir: string;
  root: string;
  outside: string;
  policy: string;
  state: string;
}

/** Arborescence SYNTHÉTIQUE : racine exposée, secret hors racine, politique locale de l'agent. */
export async function agentWorkspace(
  extra: { files?: Record<string, Buffer | string>; resources?: object[] } = {},
): Promise<AgentWorkspace> {
  const dir = await mkdtemp(join(tmpdir(), 'relais-agent-ws-'));
  const root = join(dir, 'docs');
  const outside = join(dir, 'secret-hors-racine');
  await mkdir(join(root, 'sous-dossier'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, 'secret.txt'), 'SECRET HORS RACINE');
  await writeFile(join(root, 'notes.txt'), '0123456789');
  await writeFile(join(root, 'sous-dossier', 'interieur.txt'), 'dans le sous-dossier');
  for (const [name, content] of Object.entries(extra.files ?? {})) {
    await writeFile(join(root, name), content);
  }
  const policy = join(dir, 'policy.json');
  await writeFile(
    policy,
    JSON.stringify({
      resources: extra.resources ?? [
        { id: 'docs', kind: 'files', label: 'Documents de test', root },
      ],
    }),
  );
  return { dir, root, outside, policy, state: join(dir, 'etat') };
}
