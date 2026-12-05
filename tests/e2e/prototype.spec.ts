import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const SCREENS = [
  ['connexion', '/prototype/connexion'],
  ['tableau-de-bord', '/prototype/tableau-de-bord'],
  ['dossiers', '/prototype/dossiers'],
  ['application', '/prototype/application'],
  ['documents', '/prototype/documents'],
  ['galerie', '/prototype/galerie'],
  ['editeur', '/prototype/editeur'],
  ['recettes', '/prototype/recettes'],
  ['referent', '/referent/accueil'],
  ['administration', '/prototype/administration'],
] as const;

async function open(page: Page, url: string, theme: 'light' | 'dark') {
  await page.addInitScript((t) => localStorage.setItem('relais.theme', t), theme);
  await page.goto(url);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.locator('h1')).toBeVisible();
}

for (const theme of ['light', 'dark'] as const) {
  for (const [name, url] of SCREENS) {
    test(`écran ${name} (${theme}) : accessible et stable visuellement`, async ({ page }) => {
      await open(page, url, theme);
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
      await expect(page).toHaveScreenshot(`${name}-${theme}.png`, {
        fullPage: true,
      });
    });
  }
}

test('le thème choisi est conservé après rechargement', async ({ page }) => {
  await page.goto('/prototype/tableau-de-bord');
  await page.getByLabel('Thème sombre').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('navigation entièrement utilisable au clavier', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Parcours clavier couvert sur desktop');
  await page.goto('/prototype/tableau-de-bord');
  await expect(page.locator('h1')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Aller au contenu' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#contenu')).toBeFocused();
});

test('menu mobile : ouverture, fermeture par Échap', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Menu dédié au mobile');
  await page.goto('/prototype/tableau-de-bord');
  const toggle = page.getByRole('button', { name: 'Menu de navigation' });
  await expect(page.getByRole('link', { name: 'Dossiers' })).toBeHidden();
  await toggle.click();
  await expect(page.getByRole('link', { name: 'Dossiers' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('link', { name: 'Dossiers' })).toBeHidden();
});
