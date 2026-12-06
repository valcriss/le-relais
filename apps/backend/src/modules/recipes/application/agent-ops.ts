import type { Readable } from 'node:stream';
import type { AgentBroker, JobKind, JobSpec } from '../../agents/application/broker.js';

/** Échec d'une opération sur l'agent : code stable (jamais de message brut de l'agent ni de détail sensible). */
export class OpError extends Error {
  constructor(
    readonly code: string,
    /** Détails non sensibles à conserver sur l'étape (ex. fin de la sortie d'erreur expurgée par l'agent). */
    readonly detail: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export interface Artifact {
  name: string;
  bytes: number;
  sha256: string;
  files: number;
}

export interface CommandOutcome {
  artifact: boolean;
  bytes: number;
  sha256: string;
  durationMs: number;
  exitCode: number;
  stderrTail: string;
}

export interface VerifyOutcome {
  present: boolean;
  bytes: number;
  sha256: string;
  match: boolean;
}

export interface ArchiveStream {
  size: number;
  start: number;
  end: number;
  body: Readable;
}

export interface BuildEntry {
  name: string;
  stage: string;
}

/** Opérations de sauvegarde sur un agent (port : l'implémentation réelle passe par le courtier, les tests par un faux). */
export interface AgentOpsPort {
  runCommand(
    agentId: string,
    commandId: string,
    runId: string,
    out: string,
  ): Promise<CommandOutcome>;
  packFiles(
    agentId: string,
    resourceId: string,
    path: string,
    runId: string,
    out: string,
    exclude: string[],
  ): Promise<Artifact>;
  build(
    agentId: string,
    runId: string,
    name: string,
    entries: BuildEntry[],
    manifest: Record<string, unknown>,
    keyBase64: string | undefined,
  ): Promise<Artifact>;
  put(
    agentId: string,
    destResourceId: string,
    runId: string,
    stage: string,
    name: string,
    sha256: string,
  ): Promise<Artifact>;
  verify(
    agentId: string,
    destResourceId: string,
    name: string,
    sha256: string,
  ): Promise<VerifyOutcome>;
  remove(agentId: string, destResourceId: string, name: string): Promise<void>;
  clean(agentId: string, runId: string): Promise<void>;
  openArchive(
    agentId: string,
    destResourceId: string,
    name: string,
    range: string | undefined,
    signal?: AbortSignal,
  ): Promise<ArchiveStream>;
}

export interface OpTimeouts {
  /** Commande, empaquetage, assemblage, dépôt : opérations longues (volumes de données). */
  long: number;
  /** Vérification, suppression, nettoyage. */
  short: number;
  /** Ouverture d'un téléchargement. */
  open: number;
}

export const DEFAULT_TIMEOUTS: OpTimeouts = {
  long: 2 * 3_600_000,
  short: 10 * 60_000,
  open: 30_000,
};

const int = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new OpError('agent_error');
  return v;
};
const hex = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[a-f0-9]{64}$/.test(v)) throw new OpError('agent_error');
  return v;
};
const text = (v: unknown, max: number): string => {
  if (typeof v !== 'string' || v.length > max) throw new OpError('agent_error');
  return v;
};

/** Implémentation par le courtier : chaque ordre est validé, son résultat borné et contrôlé avant usage. */
export class AgentOps implements AgentOpsPort {
  constructor(
    private readonly broker: AgentBroker,
    private readonly timeouts: OpTimeouts = DEFAULT_TIMEOUTS,
  ) {}

  private async submit(agentId: string, spec: JobSpec, timeout: number, signal?: AbortSignal) {
    const out = await this.broker.submit(agentId, spec, timeout, signal);
    if (!out.ok) throw new OpError(out.code);
    return out;
  }

  /** Ordre sans flux de retour : le corps est vidé (la réponse à l'agent en dépend) puis les méta contrôlées. */
  private async call(
    agentId: string,
    kind: JobKind,
    resourceId: string,
    args: Record<string, unknown>,
    timeout: number,
  ): Promise<Record<string, unknown>> {
    const out = await this.submit(agentId, { kind, resourceId, path: '', args }, timeout);
    out.body.resume();
    return out.meta;
  }

  async runCommand(agentId: string, commandId: string, runId: string, out: string) {
    const m = await this.call(
      agentId,
      'cmd.run',
      commandId,
      { run: runId, out },
      this.timeouts.long,
    );
    return {
      artifact: m['artifact'] === true,
      bytes: int(m['bytes']),
      sha256: hex(m['sha256']),
      durationMs: int(m['durationMs']),
      exitCode: typeof m['exitCode'] === 'number' ? m['exitCode'] : -1,
      stderrTail: text(m['stderrTail'] ?? '', 4096),
    };
  }

  private artifact(m: Record<string, unknown>): Artifact {
    return {
      name: text(m['name'], 200),
      bytes: int(m['bytes']),
      sha256: hex(m['sha256']),
      files: int(m['files'] ?? 0),
    };
  }

  async packFiles(
    agentId: string,
    resourceId: string,
    path: string,
    runId: string,
    out: string,
    exclude: string[],
  ) {
    const spec: JobSpec = {
      kind: 'fs.pack',
      resourceId,
      path,
      args: { run: runId, out, exclude },
    };
    const res = await this.submit(agentId, spec, this.timeouts.long);
    res.body.resume();
    return this.artifact(res.meta);
  }

  async build(
    agentId: string,
    runId: string,
    name: string,
    entries: BuildEntry[],
    manifest: Record<string, unknown>,
    keyBase64: string | undefined,
  ) {
    const m = await this.call(
      agentId,
      'pack.build',
      '',
      { run: runId, name, entries, manifest, ...(keyBase64 ? { key: keyBase64 } : {}) },
      this.timeouts.long,
    );
    return this.artifact(m);
  }

  async put(
    agentId: string,
    destResourceId: string,
    runId: string,
    stage: string,
    name: string,
    sha256: string,
  ) {
    const m = await this.call(
      agentId,
      'dest.put',
      destResourceId,
      { run: runId, stage, name, sha256 },
      this.timeouts.long,
    );
    return this.artifact(m);
  }

  async verify(agentId: string, destResourceId: string, name: string, sha256: string) {
    const m = await this.call(
      agentId,
      'dest.verify',
      destResourceId,
      { name, sha256 },
      this.timeouts.long,
    );
    return {
      present: m['present'] === true,
      bytes: int(m['bytes'] ?? 0),
      sha256: typeof m['sha256'] === 'string' && m['sha256'] ? hex(m['sha256']) : '',
      match: m['match'] === true,
    };
  }

  async remove(agentId: string, destResourceId: string, name: string) {
    await this.call(agentId, 'dest.delete', destResourceId, { name }, this.timeouts.short);
  }

  async clean(agentId: string, runId: string) {
    await this.call(agentId, 'stage.clean', '', { run: runId }, this.timeouts.short);
  }

  async openArchive(
    agentId: string,
    destResourceId: string,
    name: string,
    range: string | undefined,
    signal?: AbortSignal,
  ): Promise<ArchiveStream> {
    const out = await this.submit(
      agentId,
      { kind: 'fs.read', resourceId: destResourceId, path: name, ...(range ? { range } : {}) },
      this.timeouts.open,
      signal,
    );
    const size = Number(out.meta['size']);
    const start = Number(out.meta['start']);
    const end = Number(out.meta['end']);
    const valid = size === 0 ? start === 0 && end === -1 : start >= 0 && end >= start && end < size;
    if (![size, start, end].every(Number.isSafeInteger) || size < 0 || !valid) {
      out.body.destroy();
      throw new OpError('agent_error');
    }
    return { size, start, end, body: out.body };
  }
}
