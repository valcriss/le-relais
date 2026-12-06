import type { Db } from '../../../db.js';

/** Tables propres à l'installation qui les porte : jamais sauvegardées ni restaurées. */
export const EXCLUDED_TABLES = ['Session', 'ReferentSession', 'SystemState'] as const;
const NEVER_TOUCHED = new Set(['_prisma_migrations', 'SystemState']);

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const BATCH = 500;

type Q = Pick<Db, '$queryRawUnsafe' | '$executeRawUnsafe'>;

export async function allTables(q: Q): Promise<string[]> {
  const rows = await q.$queryRawUnsafe<{ name: string }[]>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname`,
  );
  return rows.map((r) => r.name).filter((n) => !NEVER_TOUCHED.has(n));
}

export async function backedUpTables(q: Q): Promise<string[]> {
  const excluded = new Set<string>(EXCLUDED_TABLES);
  return (await allTables(q)).filter((t) => !excluded.has(t));
}

export async function latestMigration(q: Q): Promise<string> {
  const rows = await q.$queryRawUnsafe<{ name: string }[]>(
    `SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL
     ORDER BY finished_at DESC, migration_name DESC LIMIT 1`,
  );
  return rows[0]?.name ?? '';
}

export async function countRows(q: Q, table: string): Promise<number> {
  const r = await q.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${quote(table)}`);
  return Number(r[0]!.n);
}

/** Lit une table par lots (JSON, une ligne par enregistrement) dans l'instantané de la transaction. */
export async function* dumpTable(q: Q, table: string): AsyncGenerator<string[]> {
  for (let offset = 0; ; offset += BATCH) {
    const rows = await q.$queryRawUnsafe<{ j: string }[]>(
      `SELECT row_to_json(t)::text AS j FROM ${quote(table)} t ORDER BY ctid LIMIT ${BATCH} OFFSET ${offset}`,
    );
    if (rows.length === 0) return;
    yield rows.map((r) => r.j);
    if (rows.length < BATCH) return;
  }
}

interface ForeignKey {
  child: string;
  parent: string;
  ccol: string;
  pcol: string;
}

async function foreignKeys(q: Q): Promise<ForeignKey[]> {
  return q.$queryRawUnsafe<ForeignKey[]>(
    `SELECT cl.relname AS child, pl.relname AS parent,
            (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = c.conkey[1]) AS ccol,
            (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = c.confrelid AND a.attnum = c.confkey[1]) AS pcol
     FROM pg_constraint c
     JOIN pg_class cl ON cl.oid = c.conrelid
     JOIN pg_class pl ON pl.oid = c.confrelid
     WHERE c.contype = 'f' AND cl.relnamespace = 'public'::regnamespace`,
  );
}

/** Ordre d'insertion : parents avant enfants. Les références circulaires entre tables sont refusées. */
export async function insertionOrder(
  q: Q,
  tables: string[],
): Promise<{ order: string[]; selfRefs: Map<string, ForeignKey> }> {
  const set = new Set(tables);
  const fks = (await foreignKeys(q)).filter((f) => set.has(f.child) && set.has(f.parent));
  const selfRefs = new Map<string, ForeignKey>();
  const deps = new Map<string, Set<string>>(tables.map((t) => [t, new Set()]));
  for (const f of fks) {
    if (f.child === f.parent) selfRefs.set(f.child, f);
    else deps.get(f.child)!.add(f.parent);
  }
  const order: string[] = [];
  const state = new Map<string, 1 | 2>();
  const visit = (t: string) => {
    if (state.get(t) === 2) return;
    if (state.get(t) === 1) throw new Error(`Références circulaires entre tables : ${t}`);
    state.set(t, 1);
    for (const p of [...deps.get(t)!].sort()) visit(p);
    state.set(t, 2);
    order.push(t);
  };
  for (const t of [...tables].sort()) visit(t);
  return { order, selfRefs };
}

/** Réordonne les lignes d'une table auto-référencée : un parent précède toujours ses enfants. */
export function parentsFirst(lines: string[], ccol: string, pcol: string): string[] {
  const rows = lines.map((l) => ({ line: l, json: JSON.parse(l) as Record<string, unknown> }));
  const byKey = new Map(rows.map((r) => [String(r.json[pcol]), r]));
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (r: (typeof rows)[number], depth = 0) => {
    const key = String(r.json[pcol]);
    if (seen.has(key)) return;
    if (depth > rows.length) throw new Error('Référence circulaire dans les données.');
    const parent = r.json[ccol] === null ? undefined : byKey.get(String(r.json[ccol]));
    if (parent) visit(parent, depth + 1);
    seen.add(key);
    out.push(r.line);
  };
  for (const r of rows) visit(r);
  return out;
}

/** Vide toutes les tables restaurables (hors journal des migrations et état de l'installation). */
export async function truncateAll(q: Q): Promise<void> {
  const all = await allTables(q);
  if (all.length > 0) await q.$executeRawUnsafe(`TRUNCATE ${all.map(quote).join(', ')} CASCADE`);
}

export async function insertLines(q: Q, table: string, lines: string[]): Promise<void> {
  for (let i = 0; i < lines.length; i += BATCH) {
    const chunk = lines.slice(i, i + BATCH);
    await q.$executeRawUnsafe(
      `INSERT INTO ${quote(table)} SELECT * FROM json_populate_recordset(NULL::${quote(table)}, $1::json)`,
      `[${chunk.join(',')}]`,
    );
  }
}
