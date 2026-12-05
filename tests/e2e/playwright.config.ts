import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  outputDir: '../../test-results',
  reporter: [['list'], ['html', { outputFolder: '../../playwright-report', open: 'never' }]],
  // Traces désactivées par défaut (coût CPU) ; à activer pour déboguer un échec.
  use: {
    baseURL: 'http://127.0.0.1:4300',
    trace: 'off',
    // Navigateur préinstallé (environnement sans téléchargement) : PLAYWRIGHT_CHROMIUM_PATH.
    launchOptions: process.env['PLAYWRIGHT_CHROMIUM_PATH']
      ? { executablePath: process.env['PLAYWRIGHT_CHROMIUM_PATH'], args: ['--no-sandbox'] }
      : {},
  },
  webServer: {
    command: 'pnpm --filter @relais/frontend exec ng serve --port 4300 --host 127.0.0.1',
    url: 'http://127.0.0.1:4300',
    reuseExistingServer: !process.env['CI'],
    timeout: 120_000,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01 } },
});
