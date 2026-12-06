import AxeBuilder from '@axe-core/playwright';
import {
  type APIRequestContext,
  type BrowserContext,
  type Page,
  expect,
  test,
} from '@playwright/test';
import { addAuthenticator, fillSetupAccount, freshTotp, resetBackend } from './auth.helpers';

// Parcours du lot 8 : santé, maintenance, sauvegarde chiffrée locale, clé, vérification, protection,
// téléchargement journalisé et réglages. La restauration est une commande serveur (CLI) : elle est
// testée sur base réelle par les tests d'intégration, jamais depuis le navigateur.
test.describe.configure({ mode: 'serial' });

let context: BrowserContext;
let page: Page;
let request: APIRequestContext;
let secret = '';

async function answerReauthIfAsked(p: Page) {
  const dialog = p.getByRole('dialog', { name: 'Confirmer votre identité' });
  try {
    await dialog.waitFor({ state: 'visible', timeout: 3000 });
  } catch {
    return;
  }
  await dialog.getByLabel('Code TOTP à 6 chiffres').fill(await freshTotp(request, secret));
  await dialog.getByRole('button', { name: 'Confirmer' }).click();
  await expect(dialog).toBeHidden();
}

test.beforeAll(async ({ browser, playwright }) => {
  test.setTimeout(120_000);
  request = await playwright.request.newContext();
  await resetBackend(request);
  context = await browser.newContext({ baseURL: 'http://localhost:4300' });
  page = await context.newPage();
  await addAuthenticator(context, page);
  await page.goto('/installation');
  await fillSetupAccount(page);
  await page.getByRole('button', { name: 'Continuer' }).click();
  secret = (await page.getByTestId('totp-secret').textContent())!.trim();
  await page.getByLabel('Code TOTP à 6 chiffres').fill(await freshTotp(request, secret));
  await page.getByRole('button', { name: 'Valider le code' }).click();
  await page.getByRole('button', { name: 'Enregistrer une Passkey' }).click();
  await expect(page.getByRole('list', { name: 'Passkeys enregistrées' })).toBeVisible();
  await page.getByRole('button', { name: 'Continuer' }).click();
  await page.getByRole('button', { name: 'Générer les codes' }).click();
  await page.getByLabel('J’ai conservé ces codes en lieu sûr.').check();
  await page.getByRole('button', { name: 'Terminer l’installation' }).click();
  await expect(page).toHaveURL(/\/dossiers$/);
});

test.afterAll(async () => {
  await context.close();
  await request.dispose();
});

test('la page Système affiche la santé et reste accessible', async () => {
  await page.getByRole('link', { name: 'Système' }).first().click();
  await expect(page).toHaveURL(/\/systeme$/);
  await expect(page.getByRole('heading', { name: 'Système', level: 1 })).toBeVisible();
  const health = page.getByRole('table', { name: 'Constats de supervision' });
  await expect(health.getByRole('row', { name: /Base de données.*Conforme/ })).toBeVisible();
  await expect(
    health.getByRole('row', { name: /Sauvegardes.*Attention.*Aucune sauvegarde/ }),
  ).toBeVisible();
  await expect(page.getByText('console arrêtée')).toBeVisible();
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
});

test('sauvegarde, clé, vérification, protection et téléchargement', async () => {
  await page.getByRole('button', { name: 'Créer une sauvegarde' }).click();
  await answerReauthIfAsked(page);
  const table = page.getByRole('table', { name: 'Sauvegardes disponibles' });
  await expect(
    table.getByRole('cell', { name: /^relais-\d{8}T\d{6}Z-manual-[0-9a-f]{6}\.rlb/ }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Afficher la clé de sauvegarde' }).click();
  await answerReauthIfAsked(page);
  const key = (await page.locator('#backup-key').textContent())!.trim();
  expect(Buffer.from(key, 'base64')).toHaveLength(32);
  await page.getByRole('button', { name: 'Masquer la clé' }).click();
  await expect(page.locator('#backup-key')).toBeHidden();

  await table.getByRole('button', { name: /^Vérifier/ }).click();
  await expect(table.getByText('Vérifiée')).toBeVisible();
  await table.getByRole('button', { name: /^Protéger/ }).click();
  await expect(table.getByText('Protégée')).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    table
      .getByRole('button', { name: /^Télécharger/ })
      .click()
      .then(() => answerReauthIfAsked(page)),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.rlb$/);
  const content = await (await download.createReadStream()).toArray();
  expect(
    Buffer.concat(content as Buffer[])
      .subarray(0, 4)
      .toString(),
  ).toBe('RLB1');
  expect(Buffer.concat(content as Buffer[]).includes(Buffer.from(key))).toBe(false);

  // Une sauvegarde protégée ne se supprime pas ; après retrait de la protection, oui (confirmation puis ré-authentification).
  await table.getByRole('button', { name: /^Supprimer/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Supprimer' }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByRole('alert')).toContainText(/protégée/i);
  await table.getByRole('button', { name: /^Retirer la protection/ }).click();
  await table.getByRole('button', { name: /^Supprimer/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Supprimer' }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByRole('paragraph').filter({ hasText: 'Aucune sauvegarde.' })).toBeVisible();
});

test('maintenance et réglages de sauvegarde automatique', async () => {
  await page.getByRole('button', { name: 'Démarrer la maintenance' }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByText('Maintenance en cours.')).toBeVisible();
  await expect(
    page
      .getByRole('table', { name: 'Constats de supervision' })
      .getByRole('row', { name: /Mode de fonctionnement.*Attention/ }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Terminer la maintenance' }).click();
  await expect(page.getByRole('button', { name: 'Démarrer la maintenance' })).toBeVisible();

  const form = page.getByRole('form', { name: 'Sauvegarde automatique' });
  await form.getByLabel('Activer la sauvegarde automatique').check();
  await form.getByLabel('Toutes les (heures)').fill('12');
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText('Réglages enregistrés.')).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('form', { name: 'Sauvegarde automatique' }).getByLabel('Toutes les (heures)'),
  ).toHaveValue('12');
});

test('les sondes publiques restent minimales et /metrics est fermé sans jeton', async () => {
  const live = await request.get('http://127.0.0.1:3100/health/live');
  expect(live.status()).toBe(200);
  const ready = await request.get('http://127.0.0.1:3100/health/ready');
  expect(await ready.json()).toEqual({ status: 'ok' });
  expect((await request.get('http://127.0.0.1:3100/metrics')).status()).toBe(404);
  expect((await request.get('http://127.0.0.1:3100/api/v1/system/status')).status()).toBe(401);
});
