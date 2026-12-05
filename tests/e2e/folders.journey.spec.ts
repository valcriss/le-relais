import AxeBuilder from '@axe-core/playwright';
import {
  type APIRequestContext,
  type BrowserContext,
  type Page,
  expect,
  test,
} from '@playwright/test';
import {
  BACKEND,
  addAuthenticator,
  fillSetupAccount,
  freshTotp,
  resetBackend,
} from './auth.helpers';

// Parcours du lot 3 : dossiers, modèles, droits sur les racines, déplacement, contacts, procédures,
// documents chiffrés. Données exclusivement synthétiques ; aucun destinataire ni agent réels.
test.describe.configure({ mode: 'serial' });

let context: BrowserContext;
let page: Page;
let request: APIRequestContext;
let secret = '';

async function axeViolations(p: Page): Promise<string[]> {
  const r = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.length}`);
}

async function createFolder(p: Page, name: string, template: string) {
  await p.getByRole('button', { name: 'Nouveau dossier' }).click();
  const dialog = p.getByRole('dialog', { name: 'Nouveau dossier' });
  await dialog.getByLabel('Nom du dossier').fill(name);
  await dialog.getByRole('radio', { name: new RegExp(template) }).check();
  await dialog.getByRole('button', { name: 'Créer le dossier' }).click();
  await expect(p.getByRole('heading', { name, level: 1 })).toBeVisible();
}

/** La réauthentification n'est demandée que si la dernière est trop ancienne : répondre si elle apparaît. */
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

async function openFolder(p: Page, name: string) {
  await p.goto('/dossiers');
  await p.getByRole('list', { name: 'Dossiers' }).getByRole('link', { name }).click();
  await expect(p.getByRole('heading', { name, level: 1 })).toBeVisible();
}

test.beforeAll(async ({ browser, playwright }) => {
  request = await playwright.request.newContext();
  await resetBackend(request);
  context = await browser.newContext({ baseURL: 'http://localhost:4300' });
  page = await context.newPage();
  await addAuthenticator(context, page);

  // Installation du propriétaire (compte, TOTP, Passkey, codes) puis arrivée sur les dossiers.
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

test('dossiers : état vide accessible, racines de modèles différents, sous-dossier, arborescence', async () => {
  await expect(page.getByText('Aucun dossier')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  await createFolder(page, 'Serveur maison', 'Serveur');
  await page.getByRole('button', { name: 'Sous-dossier' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nouveau dossier' });
  await expect(dialog).toContainText('Dans « Serveur maison »');
  await dialog.getByLabel('Nom du dossier').fill('Sauvegardes');
  await dialog.getByRole('button', { name: 'Créer le dossier' }).click();
  await expect(page.getByRole('heading', { name: 'Sauvegardes', level: 1 })).toBeVisible();

  await page.goto('/dossiers');
  await createFolder(page, 'Papiers', 'Documents');

  await page.goto('/dossiers');
  const links = page.getByRole('list', { name: 'Dossiers' }).getByRole('link');
  await expect(links).toHaveCount(3);
  await expect(links.filter({ hasText: 'Sauvegardes' })).toBeVisible();

  // Recherche à plat, puis retour à l'arborescence.
  await page.getByRole('searchbox', { name: 'Rechercher un dossier' }).fill('sauve');
  await page.getByRole('button', { name: 'Rechercher', exact: true }).click();
  await expect(links).toHaveCount(1);
  await page.getByRole('button', { name: 'Afficher l’arborescence' }).click();
  await expect(links).toHaveCount(3);
});

test('fiche : instructions Markdown sans HTML actif, enregistrement, accessibilité', async () => {
  await openFolder(page, 'Serveur maison');
  await page
    .getByLabel('Instructions (Markdown)')
    .fill('# Consignes\n\n<script>window.__xss = 1</script>\n\nAppeler le **support**.');
  await page.getByRole('button', { name: 'Aperçu des instructions' }).click();
  const rendered = page.locator('form rl-markdown');
  await expect(rendered.getByRole('heading', { name: 'Consignes' })).toBeVisible();
  await expect(rendered.locator('strong')).toHaveText('support');
  await expect(rendered.locator('script')).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
  ).toBeUndefined();

  await page.getByLabel('Description').fill('Serveur de la maison');
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByText('Dossier enregistré.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Description')).toHaveValue('Serveur de la maison');
  expect(await axeViolations(page)).toEqual([]);
});

test('contacts et procédures : annuaire global, association au dossier, procédure Markdown', async () => {
  await page.goto('/contacts');
  await page.getByRole('button', { name: 'Nouveau contact' }).click();
  await page.getByLabel('Nom', { exact: true }).fill('Alex Martin');
  await page.getByLabel('Adresses e-mail (séparées par des virgules)').fill('alex@exemple.test');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByRole('cell', { name: 'Alex Martin', exact: true })).toBeVisible();

  await openFolder(page, 'Serveur maison');
  await page.getByLabel('Contact à associer').selectOption({ label: 'Alex Martin' });
  await page.getByLabel('Rôle pour ce dossier').fill('Astreinte');
  await page.getByRole('button', { name: 'Associer le contact' }).click();
  await expect(page.getByRole('cell', { name: /Astreinte/ })).toBeVisible();

  await page.getByRole('button', { name: 'Ajouter une procédure' }).click();
  await page.getByLabel('Titre', { exact: true }).fill('Redémarrer le serveur');
  await page.getByLabel('Contenu (Markdown)').fill('1. Couper\n2. Rallumer');
  await page.getByRole('button', { name: 'Enregistrer la procédure' }).click();
  await expect(page.locator('summary', { hasText: 'Redémarrer le serveur' })).toBeVisible();
});

test('documents : dépôt chiffré, aperçu des types sûrs, téléchargement, renommage', async () => {
  await openFolder(page, 'Serveur maison');
  await page.getByLabel('Ajouter un document').setInputFiles({
    name: 'consignes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Contenu synthétique de test'),
  });
  const row = page.getByRole('row', { name: /consignes\.txt/ });
  await expect(row).toBeVisible();

  await row.getByRole('button', { name: /Aperçu/ }).click();
  const preview = page.getByRole('dialog', { name: 'consignes.txt' });
  await expect(preview).toContainText('Contenu synthétique de test');
  const href = await preview.getByRole('link', { name: 'Télécharger' }).getAttribute('href');
  expect(href).toMatch(/^\/api\/v1\/documents\/[0-9a-f-]+\/content$/);
  await preview.getByRole('button', { name: 'Fermer' }).click();

  // Le contenu téléchargé est identique au dépôt (déchiffrement), servi en pièce jointe.
  const res = await context.request.get(`http://localhost:4300${href}`);
  expect(res.status()).toBe(200);
  expect(await res.text()).toBe('Contenu synthétique de test');
  expect(res.headers()['x-content-type-options']).toBe('nosniff');

  await row.getByRole('button', { name: /Renommer/ }).click();
  await page.getByLabel('Nouveau nom').fill('consignes-v2.txt');
  await page.getByRole('button', { name: 'Renommer', exact: true }).click();
  await expect(page.getByRole('row', { name: /consignes-v2\.txt/ })).toBeVisible();
});

test('droits : héritage depuis la racine, aperçu « ce que voit la personne »', async () => {
  await openFolder(page, 'Serveur maison');
  await page.getByLabel('Nouvelle personne de confiance').fill('Alice');
  await page.getByRole('button', { name: 'Ajouter la personne' }).click();
  const choice = page.locator('.choice', { hasText: 'Alice' });
  await expect(choice).toBeVisible();
  await choice.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Enregistrer les droits' }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByText('Droits enregistrés.')).toBeVisible();

  await choice.getByRole('button', { name: /Voir ce qu’elle voit/ }).click();
  const preview = page.getByRole('heading', { name: /Aperçu en lecture seule : Alice/ });
  await expect(preview).toBeVisible();
  await expect(page.locator('h3 + ul li')).toHaveText(['Serveur maison', 'Sauvegardes']);

  // Un sous-dossier ne porte aucun droit propre : il affiche l'héritage.
  await page.getByRole('link', { name: 'Sauvegardes' }).click();
  await expect(page.getByRole('heading', { name: 'Sauvegardes', level: 1 })).toBeVisible();
  await expect(page.getByText('hérite des droits de sa racine « Serveur maison »')).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
});

test('déplacement : aperçu des pertes de droits, confirmation explicite, réauthentification', async () => {
  await openFolder(page, 'Sauvegardes').catch(async () => {
    await page.goto('/dossiers');
    await page.getByRole('link', { name: 'Sauvegardes' }).click();
  });
  await page.getByRole('button', { name: 'Déplacer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /Déplacer « Sauvegardes »/ });
  await dialog.getByLabel('Nouvel emplacement').selectOption({ label: 'Papiers' });
  await expect(dialog).toContainText('Alice : perd l’accès');
  const submit = dialog.getByRole('button', { name: 'Déplacer', exact: true });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel('Je confirme ces pertes de droits.').check();
  await submit.click();
  await answerReauthIfAsked(page);
  await expect(dialog).toBeHidden();

  // Sous « Papiers » désormais : l'arborescence et le fil d'Ariane le montrent, l'ACL de Papiers s'applique.
  await expect(page.getByRole('navigation').getByText('Papiers')).toBeVisible();
  await expect(page.getByText('hérite des droits de sa racine « Papiers »')).toBeVisible();
});

test('refus d’accès : sans session, l’API des dossiers et des documents est fermée', async () => {
  const anonymous = await request.get(`${BACKEND}/api/v1/folders`);
  expect(anonymous.status()).toBe(401);
  const doc = await request.get(
    `${BACKEND}/api/v1/documents/00000000-0000-4000-8000-000000000000/content`,
  );
  expect(doc.status()).toBe(401);
  const grants = await request.get(
    `${BACKEND}/api/v1/roots/00000000-0000-4000-8000-000000000000/grants`,
  );
  expect(grants.status()).toBe(401);
});
