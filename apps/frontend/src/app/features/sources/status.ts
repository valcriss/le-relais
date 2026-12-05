import type { AgentStatus } from '@relais/contracts';
import type { StatusKind } from '../../design-system';

export const AGENT_STATUS_LABEL: Record<AgentStatus, string> = {
  pending: 'En attente d’enrôlement',
  online: 'En ligne',
  offline: 'Hors ligne',
  revoked: 'Révoqué',
};

export const AGENT_STATUS_KIND: Record<AgentStatus, StatusKind> = {
  pending: 'info',
  online: 'success',
  offline: 'warning',
  revoked: 'danger',
};
