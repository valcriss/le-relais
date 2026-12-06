import type { BackupKind, BackupView } from '@relais/contracts';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import type { Keyring } from '../../../shared/keyring.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import { selectExpired } from '../domain/retention.js';
import { open as openSealed, seal, SealError } from '../domain/seal.js';
import { readTar, type TarHandler, type TarSource, writeTar } from '../domain/tar.js';
import {
  backedUpTables,
  countRows,
  dumpTable,
  EXCLUDED_TABLES,
  insertionOrder,
  insertLines,
  latestMigration,
  parentsFirst,
  truncateAll,
} from '../infrastructure/database.js';
import type { Actor, SystemService } from './system.service.js';

export const FORMAT = 'relais-backup/1';
const FILE = /^relais-[0-9]{8}T[0-9]{6}Z-[a-z-]{4,13}-[0-9a-f]{6}\.rlb$/;
const STORAGE_FILE = /^[0-9a-f-]{36}\.enc$/;
const DB_ENTRY = /^database\/([A-Za-z][A-Za-z0-9_]{0,60})\.ndjson$/;
const STORAGE_ENTRY = /^storage\/([0-9a-f-]{36}\.enc)$/;
const FIXED = new Set(['README.md', 'manifest.json', 'checksums.sha256']);
const MAX_SMALL = 8 * 1024 * 1024;
const KINDS: BackupKind[] = ['manual', 'auto', 'pre-migration', 'pre-restore'];
/** Les sauvegardes préventives ne sont jamais supprimées par la rétention. */
const PERMANENT: BackupKind[] = ['pre-migration', 'pre-restore'];

export type BackupErrorCode =
  | 'not_found'
  | 'bad_format'
  | 'bad_key_or_corrupt'
  | 'integrity'
  | 'schema_mismatch'
  | 'master_key_mismatch'
  | 'target_not_empty'
  | 'files_swap_failed'
  | 'busy';

export class BackupError extends Error {
  constructor(
    readonly code: BackupErrorCode,
    message: string,
  ) {
    super(message);
  }
}

interface Meta {
  name: string;
  createdAt: string;
  kind: BackupKind;
  bytes: number;
  sha256: string;
  appVersion: string;
  schema: string;
  protected: boolean;
  verifiedAt: string | null;
  verifyOk: boolean | null;
}

interface Manifest {
  format: string;
  id: string;
  createdAt: string;
  kind: BackupKind;
  appVersion: string;
  schema: string;
  keyCheck: string;
  tables: Record<string, { rows: number }>;
  storage: { files: number; bytes: number };
  excluded: string[];
  warnings: string[];
}

export interface VerifyReport {
  ok: boolean;
  problems: string[];
  tables: number;
  rows: number;
  files: number;
}

export interface RestoreReport {
  backup: string;
  tables: number;
  rows: number;
  files: number;
  dryRun: boolean;
  safeMode: boolean;
  preRestoreBackup: string | null;
}

interface ScanEntry {
  sha256: string;
  size: number;
  lines: number;
}

const README = `# Sauvegarde du Relais

Format : ${FORMAT}. Fichier .rlb = tar.gz chiffré (AES-256-GCM par blocs de 64 Kio, en-tête « RLB1 »).
La clé de déchiffrement (32 octets, base64) n'est JAMAIS dans la sauvegarde : conservez-la hors de la console.
La clé principale du Relais (RELAIS_MASTER_KEY_FILE) n'y est pas non plus : elle est nécessaire pour relire
les secrets et les documents restaurés.

Contenu : manifest.json, checksums.sha256, database/<Table>.ndjson (une ligne JSON par enregistrement),
storage/<identifiant>.enc (documents internes, déjà chiffrés par la clé principale).
Les sessions, sessions de référents et l'état technique de l'installation sont volontairement exclus.

Restauration : « relais backup restore <fichier.rlb> --key-file <clé> » sur une base migrée vide (ou avec
--replace), console arrêtée. La console démarre ensuite en MODE SÉCURISÉ : scheduler, e-mails, référents,
partages, agents et nouvelles recettes restent bloqués jusqu'à validation par l'administrateur.
Lecture manuelle : « relais backup decrypt <fichier.rlb> <sortie.tar.gz> --key-file <clé> », puis « tar -xzf ».
`;

const hex = () => randomBytes(3).toString('hex');
const compact = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');

async function hashFile(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const c of createReadStream(path)) h.update(c as Buffer);
  return h.digest('hex');
}

export interface BackupDeps {
  db: Db;
  clock: Clock;
  keyring: Keyring;
  audit: AuditService;
  system: SystemService;
  storageDir: string;
  backupDir: string;
  appVersion: string;
}

export class BackupService {
  private busy = false;
  constructor(private readonly d: BackupDeps) {}

  // ===== Catalogue =====

  private metaPath(name: string) {
    if (!FILE.test(name)) throw new BackupError('not_found', 'Sauvegarde introuvable.');
    return join(this.d.backupDir, `${name}.json`);
  }

  private view(m: Meta): BackupView {
    return { ...m };
  }

  private async readMeta(name: string): Promise<Meta> {
    try {
      const m = JSON.parse(await readFile(this.metaPath(name), 'utf8')) as Meta;
      if (m.name !== name || !KINDS.includes(m.kind)) throw new Error('meta');
      return m;
    } catch (e) {
      if (e instanceof BackupError) throw e;
      throw new BackupError('not_found', 'Sauvegarde introuvable.');
    }
  }

  async list(): Promise<BackupView[]> {
    let names: string[];
    try {
      names = await readdir(this.d.backupDir);
    } catch {
      return [];
    }
    const out: BackupView[] = [];
    for (const n of names.filter(
      (x) => FILE.test(x.replace(/\.json$/, '')) && x.endsWith('.rlb.json'),
    )) {
      try {
        out.push(this.view(await this.readMeta(n.replace(/\.json$/, ''))));
      } catch {
        // Fiche illisible : ignorée (jamais bloquante) ; le fichier reste sur le disque.
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async setProtected(name: string, value: boolean, a: Actor): Promise<BackupView> {
    const m = await this.readMeta(name);
    m.protected = value;
    await writeFile(this.metaPath(name), JSON.stringify(m), { mode: 0o600 });
    await this.record(a.ownerId, a.correlationId, 'backup.protected', name, { protected: value });
    return this.view(m);
  }

  async remove(name: string, a: Actor): Promise<void> {
    const m = await this.readMeta(name);
    if (m.protected || PERMANENT.includes(m.kind)) {
      throw new BackupError('busy', 'Cette sauvegarde est protégée.');
    }
    await this.delete(name);
    await this.record(a.ownerId, a.correlationId, 'backup.deleted', name);
  }

  /** Téléchargement de la copie chiffrée : toujours journalisé (jamais le contenu). */
  async recordDownload(name: string, a: Actor): Promise<void> {
    await this.record(a.ownerId, a.correlationId, 'backup.downloaded', name);
  }

  private async delete(name: string): Promise<void> {
    await rm(join(this.d.backupDir, name), { force: true });
    await rm(this.metaPath(name), { force: true });
  }

  private record(
    actor: string,
    correlationId: string,
    type: string,
    resource: string,
    metadata?: Record<string, string | number | boolean>,
    result: 'success' | 'failure' = 'success',
  ) {
    return this.d.audit.record({
      actor,
      type,
      result,
      correlationId,
      resource: `backup:${resource}`,
      ...(metadata ? { metadata } : {}),
    });
  }

  // ===== Création =====

  /** Crée une sauvegarde chiffrée complète (base + documents). Une seule à la fois. */
  async create(
    kind: BackupKind,
    key: Buffer,
    actor: { ownerId: string; correlationId: string },
  ): Promise<BackupView> {
    if (this.busy) throw new BackupError('busy', 'Une sauvegarde est déjà en cours.');
    this.busy = true;
    const { db, clock, keyring, backupDir, storageDir } = this.d;
    const now = clock.now();
    const id = randomBytes(8).toString('hex');
    const name = `relais-${compact(now)}-${kind}-${hex()}.rlb`;
    const work = join(backupDir, `.work-${id}`);
    try {
      await mkdir(join(work, 'database'), { recursive: true, mode: 0o700 });
      const entries: TarSource[] = [{ name: 'README.md', data: Buffer.from(README) }];
      const sums: string[] = [];
      const tables: Manifest['tables'] = {};
      let schema = '';

      // Instantané cohérent de la base : toutes les tables lues dans la même transaction.
      await db.$transaction(
        async (tx) => {
          schema = await latestMigration(tx);
          for (const table of await backedUpTables(tx)) {
            const path = join(work, 'database', `${table}.ndjson`);
            const out = createWriteStream(path, { mode: 0o600 });
            let rows = 0;
            for await (const batch of dumpTable(tx, table)) {
              rows += batch.length;
              if (!out.write(batch.join('\n') + '\n')) await once(out, 'drain');
            }
            await new Promise<void>((r, j) =>
              out.end((e: Error | null | undefined) => (e ? j(e) : r())),
            );
            const size = (await stat(path)).size;
            tables[table] = { rows };
            entries.push({ name: `database/${table}.ndjson`, path, size });
            sums.push(`${await hashFile(path)}  database/${table}.ndjson`);
          }
        },
        { isolationLevel: 'RepeatableRead', timeout: 30 * 60_000, maxWait: 10_000 },
      );

      // Documents internes (déjà chiffrés par la clé principale) : copie des fichiers présents.
      const warnings: string[] = [];
      let files = 0;
      let bytes = 0;
      let present: string[] = [];
      try {
        present = (await readdir(storageDir)).filter((n) => STORAGE_FILE.test(n)).sort();
      } catch {
        warnings.push('storage_missing');
      }
      for (const f of present) {
        const path = join(storageDir, f);
        const size = (await stat(path)).size;
        entries.push({ name: `storage/${f}`, path, size });
        sums.push(`${await hashFile(path)}  storage/${f}`);
        files++;
        bytes += size;
      }
      const docs = await db.document.findMany({ select: { id: true } }).catch(() => []);
      const have = new Set(present.map((f) => f.replace(/\.enc$/, '')));
      if (docs.some((x) => !have.has(x.id))) warnings.push('document_file_missing');

      sums.push(`${createHash('sha256').update(README).digest('hex')}  README.md`);
      const manifest: Manifest = {
        format: FORMAT,
        id,
        createdAt: now.toISOString(),
        kind,
        appVersion: this.d.appVersion,
        schema,
        keyCheck: keyring.hash('backup-check', id),
        tables,
        storage: { files, bytes },
        excluded: [...EXCLUDED_TABLES],
        warnings,
      };
      entries.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) });
      entries.push({ name: 'checksums.sha256', data: Buffer.from(sums.sort().join('\n') + '\n') });

      const tmp = join(backupDir, `${name}.part`);
      await pipeline(
        Readable.from(writeTar(entries, now)),
        createGzip(),
        async function* (src) {
          yield* seal(key, src);
        },
        createWriteStream(tmp, { mode: 0o600 }),
      );
      await rename(tmp, join(backupDir, name));
      const meta: Meta = {
        name,
        createdAt: now.toISOString(),
        kind,
        bytes: (await stat(join(backupDir, name))).size,
        sha256: await hashFile(join(backupDir, name)),
        appVersion: this.d.appVersion,
        schema,
        protected: false,
        verifiedAt: null,
        verifyOk: null,
      };
      await writeFile(this.metaPath(name), JSON.stringify(meta), { mode: 0o600 });
      await this.record(actor.ownerId, actor.correlationId, 'backup.created', name, {
        kind,
        bytes: meta.bytes,
        tables: Object.keys(tables).length,
        files,
      });
      return this.view(meta);
    } catch (e) {
      await rm(join(backupDir, `${name}.part`), { force: true });
      await this.record(
        actor.ownerId,
        actor.correlationId,
        'backup.failed',
        name,
        { kind },
        'failure',
      ).catch(() => undefined);
      throw e;
    } finally {
      this.busy = false;
      await rm(work, { recursive: true, force: true });
    }
  }

  // ===== Lecture (vérification et restauration) =====

  /** Déchiffre et parcourt la sauvegarde ; `sink` reçoit les fichiers de base et de documents. */
  private async scan(
    file: string,
    key: Buffer,
    sink?: { database: string; storage: string },
  ): Promise<{ entries: Map<string, ScanEntry>; small: Map<string, Buffer> }> {
    const entries = new Map<string, ScanEntry>();
    const small = new Map<string, Buffer>();
    let current: {
      name: string;
      hash: ReturnType<typeof createHash>;
      size: number;
      lines: number;
      chunks: Buffer[];
      fh?: Awaited<ReturnType<typeof open>>;
    } | null = null;
    const handler: TarHandler = {
      begin: async (name, size) => {
        const db = DB_ENTRY.exec(name);
        const st = STORAGE_ENTRY.exec(name);
        if (!FIXED.has(name) && !db && !st)
          throw new BackupError('bad_format', `Entrée inattendue : ${name}`);
        if (FIXED.has(name) && size > MAX_SMALL)
          throw new BackupError('bad_format', `Entrée trop grande : ${name}`);
        current = { name, hash: createHash('sha256'), size: 0, lines: 0, chunks: [] };
        if (sink && db)
          current.fh = await open(join(sink.database, `${db[1]}.ndjson`), 'wx', 0o600);
        if (sink && st) current.fh = await open(join(sink.storage, st[1]!), 'wx', 0o600);
      },
      data: async (chunk) => {
        const c = current!;
        c.hash.update(chunk);
        c.size += chunk.length;
        if (c.name.endsWith('.ndjson')) for (const b of chunk) if (b === 10) c.lines++;
        if (FIXED.has(c.name)) c.chunks.push(Buffer.from(chunk));
        if (c.fh) await c.fh.write(chunk);
      },
      end: async () => {
        const c = current!;
        await c.fh?.close();
        entries.set(c.name, { sha256: c.hash.digest('hex'), size: c.size, lines: c.lines });
        if (FIXED.has(c.name)) small.set(c.name, Buffer.concat(c.chunks));
        current = null;
      },
    };
    try {
      await pipeline(
        createReadStream(file),
        async function* (src) {
          yield* openSealed(key, src);
        },
        createGunzip(),
        async (src) => {
          await readTar(src, handler);
        },
      );
    } catch (e) {
      await (current as { fh?: Awaited<ReturnType<typeof open>> } | null)?.fh
        ?.close()
        .catch(() => undefined);
      if (e instanceof BackupError) throw e;
      if (e instanceof SealError) throw new BackupError(e.code, e.message);
      throw new BackupError('bad_format', 'Sauvegarde illisible ou corrompue.');
    }
    return { entries, small };
  }

  private check(
    scan: { entries: Map<string, ScanEntry>; small: Map<string, Buffer> },
    metaSha?: { expected: string; actual: string },
  ): { manifest: Manifest | null; problems: string[] } {
    const problems: string[] = [];
    if (metaSha && metaSha.expected !== metaSha.actual) problems.push('file_hash_mismatch');
    const raw = scan.small.get('manifest.json');
    const sums = scan.small.get('checksums.sha256');
    let manifest: Manifest | null = null;
    try {
      manifest = JSON.parse(raw?.toString('utf8') ?? '') as Manifest;
      if (manifest.format !== FORMAT) problems.push('unsupported_format');
    } catch {
      problems.push('manifest_unreadable');
    }
    if (!sums) problems.push('checksums_missing');
    else {
      const listed = new Map<string, string>();
      for (const line of sums.toString('utf8').split('\n').filter(Boolean)) {
        const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
        if (!m) problems.push('checksums_unreadable');
        else listed.set(m[2]!, m[1]!);
      }
      for (const [n, e] of scan.entries) {
        if (n === 'manifest.json' || n === 'checksums.sha256') continue;
        if (listed.get(n) !== e.sha256) problems.push(`checksum_mismatch:${n}`);
      }
      for (const n of listed.keys()) if (!scan.entries.has(n)) problems.push(`entry_missing:${n}`);
    }
    if (manifest && manifest.tables) {
      for (const [t, v] of Object.entries(manifest.tables)) {
        const e = scan.entries.get(`database/${t}.ndjson`);
        if (!e) problems.push(`table_missing:${t}`);
        else if (e.lines !== v.rows) problems.push(`row_count_mismatch:${t}`);
      }
      for (const n of scan.entries.keys()) {
        const m = DB_ENTRY.exec(n);
        if (m && !(m[1]! in manifest.tables)) problems.push(`table_unlisted:${m[1]}`);
      }
      const stored = [...scan.entries.keys()].filter((n) => STORAGE_ENTRY.test(n)).length;
      if (manifest.storage?.files !== stored) problems.push('storage_count_mismatch');
    }
    return { manifest, problems };
  }

  /** Contrôle d'intégrité complet : empreinte du fichier, déchiffrement, empreintes internes, lisibilité. */
  async verify(
    name: string,
    key: Buffer,
    a: { ownerId: string; correlationId: string },
  ): Promise<VerifyReport> {
    const meta = await this.readMeta(name);
    const file = join(this.d.backupDir, name);
    let report: VerifyReport;
    try {
      const actual = await hashFile(file);
      const scan = await this.scan(file, key);
      const { manifest, problems } = this.check(scan, { expected: meta.sha256, actual });
      if (manifest && this.d.keyring.hash('backup-check', manifest.id) !== manifest.keyCheck) {
        problems.push('master_key_mismatch');
      }
      report = {
        ok: problems.length === 0,
        problems,
        tables: Object.keys(manifest?.tables ?? {}).length,
        rows: Object.values(manifest?.tables ?? {}).reduce((s, t) => s + t.rows, 0),
        files: manifest?.storage?.files ?? 0,
      };
    } catch (e) {
      if (!(e instanceof BackupError) || e.code === 'busy') throw e;
      report = { ok: false, problems: [e.code], tables: 0, rows: 0, files: 0 };
    }
    meta.verifiedAt = this.d.clock.now().toISOString();
    meta.verifyOk = report.ok;
    await writeFile(this.metaPath(name), JSON.stringify(meta), { mode: 0o600 });
    await this.record(
      a.ownerId,
      a.correlationId,
      'backup.verified',
      name,
      { ok: report.ok },
      report.ok ? 'success' : 'failure',
    );
    return report;
  }

  // ===== Rétention et planification =====

  async retain(a: { ownerId: string; correlationId: string }): Promise<string[]> {
    const state = await this.d.system.state();
    const cs = await this.d.db.continuitySettings.findUnique({ where: { id: 1 } });
    if (cs?.state === 'CONTINUITY_ACTIVE') {
      await this.record(a.ownerId, a.correlationId, 'retention.suspended', 'all');
      return [];
    }
    const all = await this.list();
    const expired = selectExpired(
      all.map((b) => ({
        name: b.name,
        createdAt: new Date(b.createdAt),
        keep: b.protected || PERMANENT.includes(b.kind),
      })),
      { daily: state.keepDaily, weekly: state.keepWeekly, monthly: state.keepMonthly },
    );
    for (const n of expired) {
      await this.delete(n);
      await this.record(a.ownerId, a.correlationId, 'backup.expired', n);
    }
    return expired;
  }

  /** Sauvegarde automatique si elle est activée, due et possible. Retourne le nom créé, sinon null. */
  async tick(): Promise<string | null> {
    const s = await this.d.system.state();
    if (!s.autoBackup || !s.backupKeySealed || s.safeModeAt) return null;
    const now = this.d.clock.now();
    if (s.lastAutoAt && now.getTime() - s.lastAutoAt.getTime() < s.autoEveryHours * 3_600_000)
      return null;
    const a = { ownerId: 'system', correlationId: `backup-${now.getTime()}` };
    try {
      const b = await this.create('auto', await this.d.system.backupKey(), a);
      await this.d.db.systemState.update({ where: { id: 'system' }, data: { lastAutoAt: now } });
      await this.retain(a);
      return b.name;
    } catch (e) {
      // Échec journalisé ; nouvelle tentative au prochain passage (jamais de boucle serrée : lastAutoAt avance).
      await this.d.db.systemState.update({ where: { id: 'system' }, data: { lastAutoAt: now } });
      if (e instanceof BackupError && e.code === 'busy') return null;
      return null;
    }
  }

  // ===== Restauration =====

  async restore(
    name: string,
    key: Buffer,
    opts: { replace: boolean; dryRun: boolean },
    actor = { ownerId: 'cli', correlationId: `restore-${randomBytes(4).toString('hex')}` },
  ): Promise<RestoreReport> {
    const { db, keyring, clock, storageDir, backupDir } = this.d;
    const file = join(backupDir, name);
    await this.readMeta(name).catch(() => {
      throw new BackupError('not_found', 'Sauvegarde introuvable.');
    });
    const id = randomBytes(6).toString('hex');
    const dbStage = join(backupDir, `.restore-${id}`);
    const fileStage = join(storageDir, `.restore-${id}`);
    await mkdir(join(dbStage), { recursive: true, mode: 0o700 });
    await mkdir(fileStage, { recursive: true, mode: 0o700 });
    let committed = false;
    try {
      const scan = await this.scan(file, key, { database: dbStage, storage: fileStage });
      const { manifest, problems } = this.check(scan);
      if (!manifest || problems.length > 0)
        throw new BackupError('integrity', `Sauvegarde invalide : ${problems.join(', ')}`);
      if (keyring.hash('backup-check', manifest.id) !== manifest.keyCheck) {
        throw new BackupError(
          'master_key_mismatch',
          'La clé principale ne correspond pas à celle de la sauvegarde.',
        );
      }
      const current = await latestMigration(db);
      if (manifest.schema !== current) {
        throw new BackupError(
          'schema_mismatch',
          `Schéma différent (sauvegarde : ${manifest.schema}, base : ${current}) : restaurez avec la même version.`,
        );
      }
      const targetTables = await backedUpTables(db);
      const manifestTables = Object.keys(manifest.tables);
      if (targetTables.join() !== [...manifestTables].sort().join()) {
        throw new BackupError(
          'schema_mismatch',
          'Les tables de la base ne correspondent pas à la sauvegarde.',
        );
      }
      const rows = Object.values(manifest.tables).reduce((s, t) => s + t.rows, 0);
      const files = manifest.storage.files;
      const populated = (await countRows(db, 'Owner')) > 0;
      if (populated && !opts.replace) {
        throw new BackupError(
          'target_not_empty',
          'La base contient déjà des données : utilisez --replace.',
        );
      }
      const base = { backup: name, tables: manifestTables.length, rows, files, safeMode: true };
      if (opts.dryRun) return { ...base, dryRun: true, preRestoreBackup: null };

      // Filet de sécurité : l'installation actuelle est sauvegardée avant d'être remplacée.
      let pre: string | null = null;
      if (populated) pre = (await this.create('pre-restore', key, actor)).name;

      const { order, selfRefs } = await insertionOrder(db, targetTables);
      const now = clock.now();
      await db.$transaction(
        async (tx) => {
          await truncateAll(tx);
          for (const table of order) {
            const path = join(dbStage, `${table}.ndjson`);
            const self = selfRefs.get(table);
            if (self) {
              const all = (await readFile(path, 'utf8')).split('\n').filter(Boolean);
              await insertLines(tx, table, parentsFirst(all, self.ccol, self.pcol));
              continue;
            }
            const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
            let batch: string[] = [];
            for await (const line of rl) {
              if (!line) continue;
              batch.push(line);
              if (batch.length >= 500) {
                await insertLines(tx, table, batch);
                batch = [];
              }
            }
            if (batch.length > 0) await insertLines(tx, table, batch);
          }
          // Aucun e-mail, aucune opération ni aucun accès ne repart de lui-même après une restauration.
          await tx.$executeRawUnsafe(
            `UPDATE "Outbox" SET status = 'CANCELLED' WHERE status IN ('PENDING','SENDING','FAILED')`,
          );
          await tx.$executeRawUnsafe(
            `UPDATE "Job" SET status = 'UNKNOWN', "errorCode" = 'console_restarted', "finishedAt" = $1 WHERE status IN ('QUEUED','RUNNING')`,
            now,
          );
          await tx.continuitySettings.updateMany({
            where: { id: 1, maintenanceStartedAt: null },
            data: { maintenanceStartedAt: now },
          });
          await tx.systemState.upsert({
            where: { id: 'system' },
            update: { safeModeAt: now },
            create: { id: 'system', safeModeAt: now },
          });
          await tx.auditEvent.create({
            data: {
              at: now,
              actor: actor.ownerId,
              type: 'backup.restored',
              result: 'success',
              correlationId: actor.correlationId,
              resource: `backup:${name}`,
              metadata: { tables: manifestTables.length, rows, files },
            },
          });
        },
        { timeout: 30 * 60_000, maxWait: 10_000 },
      );
      committed = true;
      await this.swapFiles(fileStage, storageDir, id);
      return { ...base, dryRun: false, preRestoreBackup: pre };
    } finally {
      await rm(dbStage, { recursive: true, force: true });
      // Après validation de la base, un échec de remplacement des fichiers laisse la zone d'attente pour reprise.
      if (!committed) await rm(fileStage, { recursive: true, force: true });
    }
  }

  /** Remplace les documents : les anciens fichiers sont déplacés (jamais supprimés) vers un dossier daté. */
  private async swapFiles(stage: string, storageDir: string, id: string): Promise<void> {
    try {
      const aside = join(storageDir, `.before-restore-${compact(this.d.clock.now())}`);
      const existing = (await readdir(storageDir)).filter((n) => STORAGE_FILE.test(n));
      if (existing.length > 0) {
        await mkdir(aside, { recursive: true, mode: 0o700 });
        for (const n of existing) await rename(join(storageDir, n), join(aside, n));
      }
      for (const n of await readdir(stage)) await rename(join(stage, n), join(storageDir, n));
      await rm(stage, { recursive: true, force: true });
    } catch {
      throw new BackupError(
        'files_swap_failed',
        `Base restaurée mais documents à reprendre depuis ${stage} (id ${id}) : ne démarrez pas la console avant correction.`,
      );
    }
  }

  /** Déchiffre en tar.gz (lecture manuelle, sans la console) ; n'écrase jamais un fichier existant. */
  async decrypt(name: string, key: Buffer, out: string): Promise<void> {
    await this.readMeta(name);
    try {
      await pipeline(
        createReadStream(join(this.d.backupDir, name)),
        async function* (src) {
          yield* openSealed(key, src);
        },
        createWriteStream(out, { flags: 'wx', mode: 0o600 }),
      );
    } catch (e) {
      await rm(out, { force: true });
      if (e instanceof SealError) throw new BackupError(e.code, e.message);
      throw e;
    }
  }
}
