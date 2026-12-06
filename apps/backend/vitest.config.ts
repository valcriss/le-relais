import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.int.test.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          include: ['src/**/*.int.test.ts'],
          globalSetup: ['test/global-setup.ts'],
          fileParallelism: false, // une seule base de test partagée, remise à zéro entre les tests
          testTimeout: 20_000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/server.ts',
        'src/worker.ts',
        'src/cli.ts',
        'src/generated/**',
      ],
      // Seuils globaux (AGENTS.md) ; modules critiques (auth/tokens) à 100 %.
      thresholds: {
        lines: 85,
        branches: 80,
        'src/modules/identity/**': { lines: 100, branches: 100 },
        'src/shared/keyring.ts': { lines: 100, branches: 100 },
        // ACL, arbre et déplacements (droits par racine) : module critique.
        'src/modules/folders/application/access.service.ts': { lines: 100, branches: 100 },
        'src/modules/folders/application/grant.service.ts': { lines: 100, branches: 100 },
        'src/modules/folders/application/folder.service.ts': { lines: 100, branches: 100 },
        // Continuité/échéances, isolation des simulations et livraison : modules critiques.
        'src/modules/continuity/domain/cycle.ts': { lines: 100, branches: 100 },
        'src/modules/continuity/domain/recipients.ts': { lines: 100, branches: 100 },
        'src/modules/continuity/application/continuity.service.ts': { lines: 100, branches: 100 },
        'src/modules/continuity/application/simulation.service.ts': { lines: 100, branches: 100 },
        'src/modules/continuity/application/delivery.service.ts': { lines: 100, branches: 100 },
        // Liens, sessions, code à usage unique et droits des référents : modules critiques.
        'src/modules/referents/application/access.service.ts': { lines: 100, branches: 100 },
        'src/modules/referents/application/trusted.service.ts': { lines: 100, branches: 100 },
        'src/modules/referents/application/directory.ts': { lines: 100, branches: 100 },
        'src/modules/referents/domain/tasks.ts': { lines: 100, branches: 100 },
        // Agents : autorité de certification, authentification mTLS, courtier, sources et chemins : sécurité agent.
        'src/modules/agents/application/**': { lines: 100, branches: 100 },
        'src/modules/agents/domain/**': { lines: 100, branches: 100 },
        'src/modules/agents/presentation/agent-server.ts': { lines: 100, branches: 100 },
        'src/modules/agents/compose.ts': { lines: 100, branches: 100 },
        // Recettes : finalisation des jobs, partage, archives et droits d'accès.
        'src/modules/recipes/domain/**': { lines: 100, branches: 100 },
        'src/modules/recipes/application/job.engine.ts': { lines: 100, branches: 100 },
        'src/modules/recipes/application/share.service.ts': { lines: 100, branches: 100 },
        'src/modules/recipes/application/recipe.service.ts': { lines: 100, branches: 100 },
        'src/modules/recipes/application/archive.service.ts': { lines: 100, branches: 100 },
        // Sauvegardes : format, chiffrement et rétention (100 %) ; services et CLI : seuils relevés au niveau mesuré (lot 8).
        'src/modules/system/domain/**': { lines: 100, branches: 100 },
        'src/modules/system/presentation/cli.ts': { lines: 100, branches: 95 },
        'src/modules/system/application/backup.service.ts': { lines: 90, branches: 75 },
        'src/modules/system/application/system.service.ts': { lines: 90, branches: 78 },
      },
    },
  },
});
