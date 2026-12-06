import type { RecipeDefinition, RecipeStep } from '@relais/contracts';
import { validation } from '../../../shared/errors.js';
import { normalizeRelPath } from '../../agents/domain/paths.js';

/** Ressources de l'agent de la recette, telles que déclarées par sa politique locale. */
export interface AgentResourceInfo {
  id: string;
  kind: string;
  disruptive: boolean;
}

export interface DestinationInfo {
  id: string;
  agentId: string;
}

export interface DefinitionContext {
  agentId: string;
  resources: AgentResourceInfo[];
  destinations: DestinationInfo[];
}

/** Motif d'exclusion : mêmes bornes que l'agent (qui revalide), sans remontée ni chemin absolu. */
export function validExclusion(p: string): boolean {
  return (
    p.length > 0 &&
    p.length <= 200 &&
    !p.includes('\0') &&
    !p.includes('\\') &&
    !p.startsWith('/') &&
    !p.includes('..')
  );
}

/** Une recette est « perturbante » si une de ses commandes interrompt un service : jamais planifiée. */
export function isDisruptive(def: RecipeDefinition, resources: AgentResourceInfo[]): boolean {
  return def.steps.some(
    (s) => s.kind === 'command' && resources.find((r) => r.id === s.commandId)?.disruptive === true,
  );
}

/**
 * Valide et normalise la définition d'une recette contre l'inventaire RÉEL de l'agent : une étape ne peut viser
 * qu'une ressource ou commande déclarée localement par l'agent, jamais un chemin ou une commande libre.
 */
export function normalizeDefinition(
  def: RecipeDefinition,
  ctx: DefinitionContext,
): RecipeDefinition {
  const byId = new Map(ctx.resources.map((r) => [r.id, r]));
  const steps: RecipeStep[] = def.steps.map((s) => {
    if (s.kind === 'files') {
      const res = byId.get(s.resourceId);
      if (res?.kind !== 'files') throw validation('Ressource de fichiers inconnue pour cet agent.');
      const path = normalizeRelPath(s.path);
      if (path === null) throw validation('Chemin invalide.');
      if (!s.exclude.every(validExclusion)) throw validation('Motif d’exclusion invalide.');
      return { kind: 'files', resourceId: s.resourceId, path, exclude: [...new Set(s.exclude)] };
    }
    const cmd = byId.get(s.commandId);
    if (cmd?.kind !== 'command') throw validation('Commande inconnue pour cet agent.');
    if (cmd.disruptive) {
      const undo = s.undoCommandId === undefined ? undefined : byId.get(s.undoCommandId);
      if (undo?.kind !== 'command') {
        throw validation('Une commande perturbante exige une commande de rétablissement déclarée.');
      }
      return { kind: 'command', commandId: s.commandId, undoCommandId: s.undoCommandId! };
    }
    if (s.undoCommandId !== undefined) {
      throw validation('Le rétablissement ne concerne que les commandes perturbantes.');
    }
    return { kind: 'command', commandId: s.commandId };
  });
  const ids = [...new Set(def.destinationIds)];
  for (const id of ids) {
    const d = ctx.destinations.find((x) => x.id === id);
    if (!d || d.agentId !== ctx.agentId) {
      throw validation('Destination inconnue ou rattachée à un autre agent.');
    }
  }
  const out: RecipeDefinition = {
    steps,
    encrypt: def.encrypt,
    destinationIds: ids,
    keepLast: def.keepLast,
    everyHours: def.everyHours,
    allowSharing: def.allowSharing,
  };
  if (out.everyHours !== null && isDisruptive(out, ctx.resources)) {
    throw validation(
      'Une recette perturbante ne peut pas être planifiée : lancement manuel uniquement.',
    );
  }
  return out;
}

/** Nom d'archive : recette + horodatage UTC + fin de l'identifiant d'exécution, restreint au motif de l'agent. */
export function archiveName(recipeName: string, at: Date, jobId: string): string {
  const slug =
    recipeName
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'recette';
  const stamp = at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  const nonce = jobId.replace(/[^a-f0-9]/g, '').slice(-6);
  return `${slug}-${stamp}-${nonce}.tar.gz`;
}
