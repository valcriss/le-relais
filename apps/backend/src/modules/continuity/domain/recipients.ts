/** Adresse normalisée : espaces retirés, minuscules (comparaison insensible à la casse). */
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

export class IsolationError extends Error {
  constructor(readonly code: 'no_allowlist' | 'real_recipient' | 'not_allowlisted') {
    super(code);
  }
}

/**
 * Contrôle FINAL avant SMTP pour une simulation (SIM-002 à SIM-004) : la liste d'autorisation ne doit pas
 * être vide, ne doit contenir aucun destinataire réel (propriétaire inclus) et tout destinataire effectif
 * doit en faire partie. Appelé à CHAQUE envoi, contre la liste réelle relue à cet instant.
 */
export function assertSimulationRecipients(
  finalRecipients: string[],
  allowlist: string[],
  realRecipients: Iterable<string>,
): void {
  const allowed = new Set(allowlist.map(normalizeEmail));
  const real = new Set([...realRecipients].map(normalizeEmail));
  if (allowed.size === 0 || finalRecipients.length === 0) throw new IsolationError('no_allowlist');
  for (const a of allowed) if (real.has(a)) throw new IsolationError('real_recipient');
  for (const r of finalRecipients) {
    const n = normalizeEmail(r);
    if (real.has(n)) throw new IsolationError('real_recipient');
    if (!allowed.has(n)) throw new IsolationError('not_allowlisted');
  }
}

/** Masque une adresse pour les journaux : distingue prévu et utilisé sans divulguer l'adresse entière. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = normalizeEmail(email).split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}
