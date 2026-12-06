import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEST_URL, db, makeApp, resetDb, seedOwner } from '../../../test/helpers.js';
import { runCli } from './presentation/cli.js';

const run = promisify(execFile);
let app: FastifyInstance;
let dir: string;
let keyFile: string;
let out: string[];
let err: string[];

async function cli(...argv: string[]): Promise<number> {
  out = [];
  err = [];
  return runCli(argv, {
    backups: app.systemRuntime.backups,
    system: app.systemRuntime.system,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
}

beforeEach(async () => {
  await resetDb();
  dir = await mkdtemp(join(tmpdir(), 'relais-cli-'));
  ({ app } = await makeApp(undefined, { storageDir: join(dir, 's'), backupDir: join(dir, 'b') }));
  await seedOwner();
  const key = await app.systemRuntime.system.backupKey();
  keyFile = join(dir, 'cle.txt');
  await writeFile(keyFile, `${key.toString('base64')}\n`);
});
afterEach(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

describe('CLI relais', () => {
  it('crée, liste, vérifie, simule puis restaure', async () => {
    expect(await cli('backup', 'list')).toBe(0);
    expect(out).toEqual(['Aucune sauvegarde.']);
    expect(await cli('backup', 'create')).toBe(0);
    const name = /relais-\S+\.rlb/.exec(out[0]!)![0];
    expect(await cli('backup', 'create', '--key-file', keyFile)).toBe(0);
    expect(await cli('backup', 'list')).toBe(0);
    expect(out).toHaveLength(2);
    expect(await cli('backup', 'verify', name)).toBe(0);
    expect(out[0]).toContain('Sauvegarde valide');
    expect(await cli('backup', 'list')).toBe(0);
    expect(out.join('\n')).toContain('vérifiée');
    expect(await cli('backup', 'verify', name, '--key-file', keyFile)).toBe(0);

    expect(
      await cli('backup', 'restore', name, '--key-file', keyFile, '--dry-run', '--replace'),
    ).toBe(0);
    expect(out[0]).toContain('Simulation réussie');
    expect(await cli('backup', 'restore', name, '--key-file', keyFile, '--yes')).toBe(1);
    expect(err[0]).toContain('target_not_empty');
    expect(await cli('backup', 'restore', name, '--key-file', keyFile, '--yes', '--replace')).toBe(
      0,
    );
    expect(out.join('\n')).toContain('MODE SÉCURISÉ');
    expect(out.join('\n')).toContain('pre-restore');
    expect(await app.systemRuntime.system.safeMode()).toBe(true);
  });

  it('refuse les usages dangereux ou incomplets', async () => {
    expect(await cli('backup', 'create', '--inconnue')).toBe(2);
    expect(await cli('backup', 'create', '--key-file')).toBe(2);
    expect(await cli('backup', 'create', '--key-file', '--yes')).toBe(2);
    expect(await cli('backup', 'restore', 'x.rlb')).toBe(2);
    expect(err[0]).toContain('--key-file');
    expect(
      await cli(
        'backup',
        'restore',
        'relais-20260101T000000Z-manual-abcdef.rlb',
        '--key-file',
        keyFile,
      ),
    ).toBe(2);
    expect(err[0]).toContain('--yes');
    expect(await cli('shell', 'ls')).toBe(2);
    expect(err[0]).toContain('Usage');
    expect(await cli('backup', 'decrypt', 'a.rlb', 'b.tar.gz')).toBe(2);
    expect(
      await cli(
        'backup',
        'restore',
        'relais-20260101T000000Z-manual-abcdef.rlb',
        '--key-file',
        keyFile,
        '--yes',
      ),
    ).toBe(1);
    expect(err[0]).toContain('not_found');
    expect(await cli('backup', 'create', '--key-file', join(dir, 'absent.txt'))).toBe(1);
    expect(err[0]).toBe('Échec : fichier introuvable.');
    await writeFile(join(dir, 'courte.txt'), 'AAAA');
    expect(await cli('backup', 'create', '--key-file', join(dir, 'courte.txt'))).toBe(1);
    expect(err[0]).toContain('32 octets');
  });

  it('une vérification en échec renvoie 1 et un fichier corrompu n’est jamais restauré', async () => {
    expect(await cli('backup', 'create')).toBe(0);
    const name = /relais-\S+\.rlb/.exec(out[0]!)![0];
    const other = randomBytes(32).toString('base64');
    await writeFile(join(dir, 'autre.txt'), other);
    expect(await cli('backup', 'verify', name, '--key-file', join(dir, 'autre.txt'))).toBe(1);
    expect(err[0]).toContain('bad_key_or_corrupt');
    expect(
      await cli(
        'backup',
        'restore',
        name,
        '--key-file',
        join(dir, 'autre.txt'),
        '--yes',
        '--replace',
      ),
    ).toBe(1);
    expect(await db.owner.count()).toBe(1);
  });

  it('déchiffre pour une lecture manuelle sans clé principale ni console', async () => {
    expect(await cli('backup', 'create')).toBe(0);
    const name = /relais-\S+\.rlb/.exec(out[0]!)![0];
    const target = join(dir, 'lecture.tar.gz');
    expect(await cli('backup', 'decrypt', name, target, '--key-file', keyFile)).toBe(0);
    const head = await readFile(target);
    expect([head[0], head[1]]).toEqual([0x1f, 0x8b]); // gzip
    expect(await cli('backup', 'decrypt', name, target, '--key-file', keyFile)).toBe(1); // jamais d'écrasement
  });

  it('maintenance on/off', async () => {
    expect(await cli('maintenance', 'on')).toBe(0);
    expect(await cli('maintenance', 'on')).toBe(1);
    expect(err[0]).toContain('already_in_maintenance');
    expect(await cli('maintenance', 'off')).toBe(0);
    expect(await cli('maintenance', 'off')).toBe(1);
  });

  it('le vrai binaire « relais » crée puis vérifie une sauvegarde sans exposer la clé', async () => {
    const master = join(dir, 'master.key');
    await writeFile(master, Buffer.alloc(32, 7).toString('base64'));
    const env = {
      ...process.env,
      DATABASE_URL: TEST_URL,
      RELAIS_MASTER_KEY_FILE: master,
      RELAIS_SETUP_TOKEN_FILE: master,
      RELAIS_PUBLIC_URL: 'http://localhost:4200',
      RELAIS_STORAGE_DIR: join(dir, 's'),
      RELAIS_BACKUP_DIR: join(dir, 'b'),
    };
    const base = ['--import', 'tsx', 'src/cli.ts'];
    const created = await run(process.execPath, [...base, 'backup', 'create'], { env });
    const name = /relais-\S+\.rlb/.exec(created.stdout)![0];
    const verified = await run(process.execPath, [...base, 'backup', 'verify', name], { env });
    expect(verified.stdout).toContain('Sauvegarde valide');
    const key = (await readFile(keyFile, 'utf8')).trim();
    expect(created.stdout + created.stderr + verified.stdout + verified.stderr).not.toContain(key);
    await expect(run(process.execPath, [...base, 'shell'], { env })).rejects.toMatchObject({
      code: 2,
    });
  }, 60_000);
});
