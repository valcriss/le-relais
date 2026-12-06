import type { RecipeDefinition } from '@relais/contracts';

export interface PlannedStep {
  kind: 'files' | 'command' | 'package' | 'deposit' | 'undo';
  label: string;
}

/** Étapes d'une exécution, dans l'ordre : étapes de la recette, assemblage, un dépôt par destination. */
export function planSteps(def: RecipeDefinition, destinationNames: string[]): PlannedStep[] {
  return [
    ...def.steps.map((s): PlannedStep =>
      s.kind === 'files'
        ? { kind: 'files', label: `Archiver « ${s.path || '/'} » (${s.resourceId})` }
        : { kind: 'command', label: `Exécuter la commande « ${s.commandId} »` },
    ),
    { kind: 'package', label: 'Assembler l’archive (README, manifeste, empreintes)' },
    ...destinationNames.map((n): PlannedStep => ({
      kind: 'deposit',
      label: `Déposer et vérifier sur « ${n} »`,
    })),
  ];
}
