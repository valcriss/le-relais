import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/server.ts', 'src/worker.ts'],
      // Seuils globaux (AGENTS.md). Les modules critiques (auth/tokens, ACL, continuité,
      // isolation simulation) devront déclarer leurs propres seuils à 100 % à leur création.
      thresholds: { lines: 85, branches: 80 },
    },
  },
});
