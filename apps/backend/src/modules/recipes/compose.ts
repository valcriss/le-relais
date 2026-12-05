import type { Db } from '../../db.js';
import type { Clock } from '../../shared/clock.js';
import type { Keyring } from '../../shared/keyring.js';
import type { AgentService } from '../agents/application/agent.service.js';
import type { AgentBroker } from '../agents/application/broker.js';
import type { AuditService } from '../identity/application/audit.service.js';
import { type AgentOpsPort, AgentOps } from './application/agent-ops.js';
import { ArchiveService } from './application/archive.service.js';
import { JobEngine } from './application/job.engine.js';
import { RecipeService } from './application/recipe.service.js';
import { ShareService } from './application/share.service.js';

export interface RecipesWiring {
  db: Db;
  clock: Clock;
  keyring: Keyring;
  audit: AuditService;
  agents: AgentService;
  broker: AgentBroker;
  /** Origine publique de la console (construction des liens de partage). */
  publicOrigin: string;
  /** Verrouillage d'urgence actif : les liens de partage cessent de répondre. */
  lockedDown: () => Promise<boolean>;
  /** Transport des ordres de sauvegarde ; par défaut le courtier d'agents (injectable en test). */
  ops?: AgentOpsPort;
}

export function composeRecipes(w: RecipesWiring) {
  const ops = w.ops ?? new AgentOps(w.broker);
  const engine = new JobEngine({
    db: w.db,
    clock: w.clock,
    keyring: w.keyring,
    ops,
    audit: w.audit,
    continuityActive: async () =>
      (await w.db.continuitySettings.findUnique({ where: { id: 1 } }))?.state ===
      'CONTINUITY_ACTIVE',
  });
  const recipes = new RecipeService(w.db, w.clock, w.agents, engine, w.audit, w.lockedDown);
  const archives = new ArchiveService(w.db, w.clock, w.keyring, w.agents, ops, w.audit);
  const shares = new ShareService(
    w.db,
    w.clock,
    w.keyring,
    archives,
    w.audit,
    w.publicOrigin,
    w.lockedDown,
  );
  return {
    engine,
    recipes,
    archives,
    shares,
    /** Passage périodique : exécutions planifiées puis contrôles d'intégrité des copies. */
    async tick(): Promise<{ launched: number; verified: number }> {
      return { launched: await recipes.tick(), verified: await archives.verifyDue() };
    },
  };
}

export type RecipesRuntime = ReturnType<typeof composeRecipes>;
