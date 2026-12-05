import type { Db } from '../../../db.js';
import type { Q } from '../../folders/application/access.service.js';
import { normalizeEmail } from '../domain/recipients.js';

export type { Q };

/**
 * Personnes de confiance joignables : branché au lot 5 (adresses vérifiées, liens). Tant qu'il n'existe aucune
 * adresse de personne de confiance, l'activation ne notifie personne et le signale dans l'historique.
 */
export interface ReferentDirectory {
  /** Adresses à notifier : vérifiées et dont le lien d'accès n'est pas révoqué. */
  addresses(): Promise<{ email: string; firstName: string }[]>;
  /** TOUTES les adresses de personnes de confiance (vérifiées ou non) : jamais des adresses de test. */
  known(): Promise<string[]>;
  /** Jeton du lien d'accès d'une adresse (déchiffré pour l'envoi), null si absent ou révoqué. Jamais journalisé. */
  accessToken(email: string): Promise<string | null>;
  /** Fermeture des accès référents (sessions, liens, téléchargements) à la reprise de contrôle. */
  revokeAll(): Promise<void>;
}

export const noReferents: ReferentDirectory = {
  addresses: () => Promise.resolve([]),
  known: () => Promise.resolve([]),
  accessToken: () => Promise.resolve(null),
  revokeAll: () => Promise.resolve(),
};

/** Appelé DANS la transaction d'activation : instancie les tâches de la nouvelle activation. */
export interface ActivationHook {
  onActivated(q: Q, activationId: string, activatedAt: Date): Promise<void>;
}

export const noActivationHook: ActivationHook = { onActivated: () => Promise.resolve() };

export interface Logger {
  info(o: Record<string, unknown>, msg?: string): void;
  warn(o: Record<string, unknown>, msg?: string): void;
}

export const silentLogger: Logger = { info: () => undefined, warn: () => undefined };

/** Ensemble NORMALISÉ des destinataires réels : propriétaire, contacts et personnes de confiance. */
export class RealRecipients {
  constructor(
    private readonly db: Db,
    private readonly referents: ReferentDirectory,
  ) {}

  async all(): Promise<Set<string>> {
    const [owners, contacts, referents] = await Promise.all([
      this.db.owner.findMany({ select: { email: true } }),
      this.db.contact.findMany({ select: { emails: true } }),
      this.referents.known(),
    ]);
    return new Set([
      ...owners.map((o) => normalizeEmail(o.email)),
      ...contacts.flatMap((c) => c.emails.map(normalizeEmail)),
      ...referents.map(normalizeEmail),
    ]);
  }
}

/** Verrous consultatifs : un par domaine de transition (plan réel, simulations). */
export const CONTINUITY_LOCK = 4_203_002;
export const SIMULATION_LOCK = 4_203_003;
