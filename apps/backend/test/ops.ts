import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  type AgentOpsPort,
  type Artifact,
  type BuildEntry,
  type CommandOutcome,
  OpError,
  type VerifyOutcome,
} from '../src/modules/recipes/application/agent-ops.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Transport de sauvegarde FACTICE : un agent en mémoire (répertoire de travail et destinations). Il ne joint
 * aucun agent ni serveur réel ; les échecs sont scénarisés. `calls` garde l'ordre exact des ordres émis.
 */
export class FakeOps implements AgentOpsPort {
  readonly calls: string[] = [];
  readonly dests = new Map<string, string>();
  readonly built: { name: string; entries: BuildEntry[]; manifest: unknown; key?: string }[] = [];
  /** Échecs scénarisés : « cmd:<id> », « pack », « build », « put:<ressource> », « verify », « clean »… */
  readonly fail = new Map<string, OpError>();
  /** Commandes terminant avec un code de sortie non nul. */
  readonly exit = new Map<string, number>();
  /** Étapes suspendues jusqu'à `release()` (annulation et concurrence). */
  private gates = new Map<string, { open: () => void; wait: Promise<void> }>();
  readonly reached = new Map<string, () => void>();

  private maybeFail(key: string) {
    const e = this.fail.get(key);
    if (e) throw e;
  }

  /** Suspend la prochaine étape `key` ; la promesse retournée se résout quand l'étape est atteinte. */
  hold(key: string): Promise<void> {
    let open!: () => void;
    const wait = new Promise<void>((r) => (open = r));
    this.gates.set(key, { open, wait });
    return new Promise<void>((r) => this.reached.set(key, r));
  }

  release(key: string): void {
    this.gates.get(key)?.open();
  }

  private async step(key: string): Promise<void> {
    this.calls.push(key);
    this.reached.get(key)?.();
    const g = this.gates.get(key);
    if (g) {
      await g.wait;
      this.gates.delete(key);
    }
    this.maybeFail(key);
  }

  async runCommand(
    _a: string,
    commandId: string,
    _run: string,
    out: string,
  ): Promise<CommandOutcome> {
    await this.step(`cmd:${commandId}`);
    return {
      artifact: !commandId.startsWith('stop') && !commandId.startsWith('start'),
      bytes: 12,
      sha256: sha(`${commandId}:${out}`),
      durationMs: 3,
      exitCode: this.exit.get(commandId) ?? 0,
      stderrTail: this.exit.has(commandId) ? 'erreur de test' : '',
    };
  }

  async packFiles(
    _a: string,
    resourceId: string,
    path: string,
    _run: string,
    out: string,
  ): Promise<Artifact> {
    await this.step(`pack:${resourceId}:${path}`);
    this.maybeFail('pack');
    return { name: out, bytes: 100, sha256: sha(`${resourceId}/${path}`), files: 3 };
  }

  async build(
    _a: string,
    _run: string,
    name: string,
    entries: BuildEntry[],
    manifest: Record<string, unknown>,
    key: string | undefined,
  ): Promise<Artifact> {
    await this.step('build');
    const final = key ? `${name}.enc` : name;
    this.built.push({ name: final, entries, manifest, ...(key ? { key } : {}) });
    return {
      name: final,
      bytes: 4096,
      sha256: sha(`${final}:${JSON.stringify(entries)}`),
      files: entries.length,
    };
  }

  async put(
    _a: string,
    dest: string,
    _run: string,
    _stage: string,
    name: string,
    sum: string,
  ): Promise<Artifact> {
    await this.step(`put:${dest}`);
    this.dests.set(`${dest}/${name}`, sum);
    return { name, bytes: 4096, sha256: sum, files: 0 };
  }

  async verify(_a: string, dest: string, name: string, sum: string): Promise<VerifyOutcome> {
    await this.step(`verify:${dest}`);
    const have = this.dests.get(`${dest}/${name}`);
    return { present: have !== undefined, bytes: 4096, sha256: have ?? '', match: have === sum };
  }

  async remove(_a: string, dest: string, name: string): Promise<void> {
    await this.step(`remove:${dest}`);
    this.dests.delete(`${dest}/${name}`);
  }

  async clean(): Promise<void> {
    await this.step('clean');
  }

  async openArchive(_a: string, dest: string, name: string, range: string | undefined) {
    await this.step(`open:${dest}`);
    if (!this.dests.has(`${dest}/${name}`)) throw new OpError('not_found');
    const data = Buffer.from('X'.repeat(1000));
    const m = range ? /^bytes=(\d+)-(\d*)$/.exec(range) : null;
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Number(m[2]) : 999;
    return { size: 1000, start, end, body: Readable.from([data.subarray(start, end + 1)]) };
  }
}
