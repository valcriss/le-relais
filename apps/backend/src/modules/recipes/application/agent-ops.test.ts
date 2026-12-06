import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { AgentBroker, type Job } from '../../agents/application/broker.js';
import { AgentOps, OpError } from './agent-ops.js';

const SHA = 'a'.repeat(64);
const TIMEOUTS = { long: 2000, short: 2000, open: 2000 };

/** Agent factice : répond au prochain ordre déposé dans le courtier. */
function agentAnswering(
  broker: AgentBroker,
  answer: (job: Job) => { meta?: Record<string, unknown>; code?: string },
): Job[] {
  const seen: Job[] = [];
  void (async () => {
    for (;;) {
      const jobs = await broker.poll('a1', 50);
      for (const job of jobs) {
        seen.push(job);
        const r = answer(job);
        broker.complete(
          'a1',
          job.id,
          r.code
            ? { ok: false, code: r.code }
            : { ok: true, meta: r.meta ?? {}, body: Readable.from([Buffer.from('x')]) },
        );
      }
    }
  })();
  return seen;
}

function setup(answer: Parameters<typeof agentAnswering>[1]) {
  const broker = new AgentBroker();
  const seen = agentAnswering(broker, answer);
  return { ops: new AgentOps(broker, TIMEOUTS), seen };
}

describe('AgentOps', () => {
  it('commande : transmet identifiant et exécution, jamais d’argument libre', async () => {
    const { ops, seen } = setup(() => ({
      meta: { artifact: true, bytes: 5, sha256: SHA, durationMs: 3, exitCode: 0, stderrTail: 'ok' },
    }));
    const r = await ops.runCommand('a1', 'dump-db', 'run-1', 's1.out');
    expect(r).toEqual({
      artifact: true,
      bytes: 5,
      sha256: SHA,
      durationMs: 3,
      exitCode: 0,
      stderrTail: 'ok',
    });
    expect(seen[0]).toMatchObject({
      kind: 'cmd.run',
      resourceId: 'dump-db',
      path: '',
      args: { run: 'run-1', out: 's1.out' },
    });
    expect(Date.parse(seen[0]!.expiresAt)).toBeLessThanOrEqual(Date.now() + 5 * 60_000 + 1000);
  });

  it('commande : code de sortie absent = échec, artefact absent = faux', async () => {
    const { ops } = setup(() => ({ meta: { bytes: 0, sha256: SHA, durationMs: 0 } }));
    expect(await ops.runCommand('a1', 'c', 'r', 'o')).toMatchObject({
      artifact: false,
      exitCode: -1,
      stderrTail: '',
    });
  });

  it('un résultat sans nombre de fichiers vaut zéro', async () => {
    const { ops } = setup(() => ({ meta: { name: 'x.tar.gz', bytes: 10, sha256: SHA } }));
    expect(await ops.packFiles('a1', 'docs', '', 'r', 'o.tar.gz', [])).toMatchObject({ files: 0 });
  });

  it('empaquetage, assemblage, dépôt : arguments et méta contrôlés', async () => {
    const art = { name: 'x.tar.gz', bytes: 10, sha256: SHA, files: 2 };
    const { ops, seen } = setup(() => ({ meta: art }));
    expect(await ops.packFiles('a1', 'docs', 'sous', 'r', 'o.tar.gz', ['*.tmp'])).toEqual(art);
    expect(seen[0]).toMatchObject({ kind: 'fs.pack', resourceId: 'docs', path: 'sous' });
    expect(
      await ops.build('a1', 'r', 'n.tar.gz', [{ name: 'a', stage: 'b' }], { v: 1 }, 'CLE'),
    ).toEqual(art);
    expect(seen[1]!.args).toMatchObject({ key: 'CLE', entries: [{ name: 'a', stage: 'b' }] });
    await ops.build('a1', 'r', 'n.tar.gz', [], {}, undefined);
    expect(seen[2]!.args).not.toHaveProperty('key');
    expect(await ops.put('a1', 'coffre', 'r', 's', 'n', SHA)).toEqual(art);
    expect(seen[3]).toMatchObject({ kind: 'dest.put', resourceId: 'coffre' });
  });

  it('vérification, suppression, nettoyage', async () => {
    const { ops, seen } = setup((j) =>
      j.kind === 'dest.verify'
        ? { meta: { present: true, bytes: 3, sha256: SHA, match: true } }
        : { meta: {} },
    );
    expect(await ops.verify('a1', 'coffre', 'n', SHA)).toEqual({
      present: true,
      bytes: 3,
      sha256: SHA,
      match: true,
    });
    await ops.remove('a1', 'coffre', 'n');
    await ops.clean('a1', 'r');
    expect(seen.map((j) => j.kind)).toEqual(['dest.verify', 'dest.delete', 'stage.clean']);
    const absent = setup(() => ({ meta: { present: false } }));
    expect(await absent.ops.verify('a1', 'coffre', 'n', SHA)).toEqual({
      present: false,
      bytes: 0,
      sha256: '',
      match: false,
    });
  });

  it.each([
    ['empreinte invalide', { name: 'x', bytes: 1, sha256: 'zz', files: 0 }],
    ['taille négative', { name: 'x', bytes: -1, sha256: SHA, files: 0 }],
    ['taille non entière', { name: 'x', bytes: 1.5, sha256: SHA, files: 0 }],
    ['nom absent', { bytes: 1, sha256: SHA, files: 0 }],
    ['nom trop long', { name: 'x'.repeat(201), bytes: 1, sha256: SHA, files: 0 }],
  ])('refuse une réponse incohérente de l’agent : %s', async (_n, meta) => {
    const { ops } = setup(() => ({ meta }));
    await expect(ops.packFiles('a1', 'docs', '', 'r', 'o', [])).rejects.toMatchObject({
      code: 'agent_error',
    });
  });

  it('transmet le code d’échec de l’agent', async () => {
    const { ops } = setup(() => ({ code: 'disk_full' }));
    await expect(ops.clean('a1', 'r')).rejects.toBeInstanceOf(OpError);
    await expect(ops.clean('a1', 'r')).rejects.toMatchObject({ code: 'disk_full', detail: {} });
  });

  it('ouvre une archive en lecture : plage validée', async () => {
    const { ops, seen } = setup(() => ({ meta: { size: 100, start: 10, end: 19 } }));
    const s = await ops.openArchive('a1', 'coffre', 'n.tar.gz', 'bytes=10-19');
    expect(s).toMatchObject({ size: 100, start: 10, end: 19 });
    expect(seen[0]).toMatchObject({
      kind: 'fs.read',
      resourceId: 'coffre',
      path: 'n.tar.gz',
      range: 'bytes=10-19',
    });
    const empty = setup(() => ({ meta: { size: 0, start: 0, end: -1 } }));
    expect(await empty.ops.openArchive('a1', 'c', 'n', undefined)).toMatchObject({ size: 0 });
    expect(empty.seen[0]).not.toHaveProperty('range');
  });

  it.each([
    { size: 100, start: 10, end: 100 },
    { size: 100, start: -1, end: 5 },
    { size: 0, start: 0, end: 0 },
    { size: 'x', start: 0, end: 1 },
    { size: 100, start: 5, end: 4 },
  ])('refuse une plage incohérente %j', async (meta) => {
    const { ops } = setup(() => ({ meta }));
    await expect(ops.openArchive('a1', 'c', 'n', undefined)).rejects.toMatchObject({
      code: 'agent_error',
    });
  });
});
