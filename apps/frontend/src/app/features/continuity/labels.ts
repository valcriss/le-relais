import type { ContinuityState } from '@relais/contracts';
import type { StatusKind } from '../../design-system';

export const STATE_LABEL: Record<ContinuityState, string> = {
  STANDBY: 'Veille',
  AWAITING_CONFIRMATION: 'Confirmation demandée',
  REMINDER_1: 'Première relance',
  REMINDER_2: 'Seconde relance',
  CONTINUITY_ACTIVE: 'Continuité active',
};

export const STATE_KIND: Record<ContinuityState, StatusKind> = {
  STANDBY: 'success',
  AWAITING_CONFIRMATION: 'info',
  REMINDER_1: 'warning',
  REMINDER_2: 'warning',
  CONTINUITY_ACTIVE: 'danger',
};

export const DELIVERY_LABEL: Record<string, string> = {
  PENDING: 'En attente',
  SENDING: 'Envoi en cours',
  ACCEPTED: 'Accepté par le serveur SMTP',
  FAILED: 'Échec, nouvelle tentative prévue',
  DEAD: 'Abandonné',
  CANCELLED: 'Annulé',
};

export const TEMPLATE_LABEL: Record<string, string> = {
  confirmation_request: 'Demande de confirmation',
  reminder_1: 'Première relance',
  reminder_2: 'Seconde relance',
  activation_notice: 'Avis d’activation',
  takeover_notice: 'Avis de reprise de contrôle',
  delivery_test: 'Test de délivrabilité',
  test_address_verify: 'Vérification d’adresse de test',
};

/** Date lisible dans le fuseau du plan (jamais de format ambigu). */
export function formatDate(iso: string | null, timeZone = 'Europe/Paris'): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone,
  }).format(new Date(iso));
}
