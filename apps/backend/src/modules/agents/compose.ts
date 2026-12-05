import type { Db } from '../../db.js';
import type { Clock } from '../../shared/clock.js';
import type { Keyring } from '../../shared/keyring.js';
import type { AccessService } from '../folders/application/access.service.js';
import type { AuditService } from '../identity/application/audit.service.js';
import { AgentService } from './application/agent.service.js';
import { AuthorityService } from './application/authority.service.js';
import { AgentBroker } from './application/broker.js';
import { SourceService } from './application/source.service.js';

export interface AgentsWiring {
  db: Db;
  clock: Clock;
  keyring: Keyring;
  audit: AuditService;
  access: AccessService;
  /** URL publique de l'écoute des agents (affichée à l'enrôlement). */
  agentUrl: string;
  /** Noms (DNS ou IP) du certificat serveur de l'écoute des agents. */
  agentHosts: string[];
}

export function composeAgents(w: AgentsWiring) {
  const authority = new AuthorityService(w.db, w.clock, w.keyring);
  const agents = new AgentService(
    w.db,
    w.clock,
    w.keyring,
    authority,
    w.audit,
    w.agentUrl,
    async () => (await authority.ensure(w.agentHosts)).caSha256,
  );
  const broker = new AgentBroker();
  const sources = new SourceService(w.db, w.clock, w.access, agents, broker, w.audit);
  return { authority, agents, broker, sources, tls: () => authority.ensure(w.agentHosts) };
}

export type AgentsRuntime = ReturnType<typeof composeAgents>;
