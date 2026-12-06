import { defineConfig, devices } from '@playwright/test';

const DB =
  process.env['TEST_DATABASE_URL'] ??
  'postgresql://relais_test:test-uniquement@127.0.0.1:55432/relais_test';
const BACKEND_PORT = 3100;
const FRONT_PORT = 4300;
const AGENT_PORT = 3143;

export default defineConfig({
  testDir: '.',
  outputDir: '../../test-results',
  reporter: [['list'], ['html', { outputFolder: '../../playwright-report', open: 'never' }]],
  // Traces désactivées par défaut (coût CPU) ; à activer pour déboguer un échec.
  use: {
    // « localhost » (et non 127.0.0.1) : WebAuthn exige un RP ID de type domaine.
    baseURL: `http://localhost:${FRONT_PORT}`,
    trace: 'off',
    // Navigateur préinstallé (environnement sans téléchargement) : PLAYWRIGHT_CHROMIUM_PATH.
    launchOptions: process.env['PLAYWRIGHT_CHROMIUM_PATH']
      ? { executablePath: process.env['PLAYWRIGHT_CHROMIUM_PATH'], args: ['--no-sandbox'] }
      : {},
  },
  webServer: [
    {
      // Backend de test : base de test, horloge pilotable, SMTP vers Mailpit uniquement.
      command: 'pnpm --filter @relais/backend exec tsx test/e2e-server.ts',
      url: `http://127.0.0.1:${BACKEND_PORT}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        TEST_DATABASE_URL: DB,
        E2E_BACKEND_PORT: String(BACKEND_PORT),
        E2E_AGENT_PORT: String(AGENT_PORT),
        E2E_PUBLIC_URL: `http://localhost:${FRONT_PORT}`,
        MAILPIT_SMTP_URL: process.env['MAILPIT_SMTP_URL'] ?? 'smtp://127.0.0.1:51025',
      },
    },
    {
      command: `pnpm --filter @relais/frontend exec ng serve --port ${FRONT_PORT} --host 127.0.0.1`,
      url: `http://127.0.0.1:${FRONT_PORT}`,
      reuseExistingServer: !process.env['CI'],
      timeout: 120_000,
      env: { RELAIS_API_URL: `http://127.0.0.1:${BACKEND_PORT}` },
    },
  ],
  projects: [
    {
      name: 'desktop',
      testIgnore: /(auth|folders|continuity|referents|agents|recipes|system)\..*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'mobile',
      testIgnore: /(auth|folders|continuity|referents|agents|recipes|system)\..*\.spec\.ts/,
      use: { ...devices['Pixel 7'] },
    },
    // Parcours d'authentification réels : état partagé (base de test) → fichiers sérialisés.
    {
      name: 'auth',
      testMatch: /auth\..*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    // Lot 3 : même base de test que les parcours d'authentification → exécuté après eux, jamais en parallèle.
    {
      name: 'folders',
      testMatch: /folders\..*\.spec\.ts/,
      dependencies: ['auth'],
      use: { ...devices['Desktop Chrome'] },
    },
    // Lot 4 : même base de test → exécuté après les dossiers, jamais en parallèle.
    {
      name: 'continuity',
      testMatch: /continuity\..*\.spec\.ts/,
      dependencies: ['folders'],
      use: { ...devices['Desktop Chrome'] },
    },
    // Lot 5 : même base de test → exécuté après la continuité, jamais en parallèle.
    {
      name: 'referents',
      testMatch: /referents\..*\.spec\.ts/,
      dependencies: ['continuity'],
      use: { ...devices['Desktop Chrome'] },
    },
    // Lot 6 : même base de test → exécuté après les référents ; agent Go réel, fichiers synthétiques, boucle locale.
    {
      name: 'agents',
      testMatch: /agents\..*\.spec\.ts/,
      dependencies: ['referents'],
      use: { ...devices['Desktop Chrome'] },
    },
    // Lot 7 : même base de test → exécuté après les agents ; agent Go réel, commande de fixture, coffre local.
    {
      name: 'recipes',
      testMatch: /recipes\..*\.spec\.ts/,
      dependencies: ['agents'],
      use: { ...devices['Desktop Chrome'] },
    },
    // Lot 8 : même base de test → exécuté après les recettes, jamais en parallèle.
    {
      name: 'system',
      testMatch: /system\..*\.spec\.ts/,
      dependencies: ['recipes'],
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01 } },
});
