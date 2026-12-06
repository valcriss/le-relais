/** Rétention quotidienne / hebdomadaire / mensuelle : conserve la plus récente sauvegarde de chaque période. */
export interface Retention {
  daily: number;
  weekly: number;
  monthly: number;
}

export interface Candidate {
  name: string;
  createdAt: Date;
  /** Jamais supprimée (protégée par l'administrateur ou préventive avant migration). */
  keep?: boolean;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const month = (d: Date) => d.toISOString().slice(0, 7);
function week(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = (t.getUTCDay() + 6) % 7; // lundi = 0
  t.setUTCDate(t.getUTCDate() - dow + 3); // jeudi de la semaine
  const first = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  const n =
    1 +
    Math.round(
      ((t.getTime() - first.getTime()) / 86_400_000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7,
    );
  return `${t.getUTCFullYear()}-W${String(n).padStart(2, '0')}`;
}

/** Retourne les noms à supprimer. Les sauvegardes `keep` sont toujours conservées (et ne comptent pas). */
export function selectExpired(all: Candidate[], r: Retention): string[] {
  const sorted = [...all]
    .filter((c) => !c.keep)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const kept = new Set<string>();
  const pick = (key: (d: Date) => string, limit: number) => {
    const seen = new Set<string>();
    for (const c of sorted) {
      const k = key(c.createdAt);
      if (seen.has(k)) continue;
      if (seen.size >= limit) break;
      seen.add(k);
      kept.add(c.name);
    }
  };
  pick(day, r.daily);
  pick(week, r.weekly);
  pick(month, r.monthly);
  return sorted.filter((c) => !kept.has(c.name)).map((c) => c.name);
}
