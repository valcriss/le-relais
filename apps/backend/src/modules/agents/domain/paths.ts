/**
 * Chemin relatif confiné : jamais absolu, jamais de remontée, ni octet nul, ni antislash, segments bornés.
 * Le résultat est canonique (segments séparés par « / », sans « . » ni doublon) ; la chaîne vide désigne la racine.
 * L'agent revalide de son côté : cette vérification n'est qu'une première barrière.
 */
export function normalizeRelPath(raw: string): string | null {
  if (raw.length > 1024 || raw.includes('\0') || raw.includes('\\')) return null;
  const out: string[] = [];
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..' || seg.length > 255) return null;
    out.push(seg);
  }
  return out.join('/');
}

/** Concatène deux chemins déjà normalisés. */
export const joinRel = (base: string, rel: string): string =>
  base === '' ? rel : rel === '' ? base : `${base}/${rel}`;
