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
  MAILPIT,
  OWNER,
  addAuthenticator,
  advance,
  fillSetupAccount,
  freshTotp,
  resetBackend,
} from './auth.helpers';

// Parcours du lot 5 : personnes de confiance, liens par adresse, accès à l'activation, droits par racine,
// démarches, export protégé par un code, révocation. Tout part vers Mailpit ; données synthétiques uniquement.
test.describe.configure({ mode: 'serial' });

const TEST_BOX = 'boite-test@exemple.test';
const ALICE = 'alice@exemple.test';
const BOB = 'bob@exemple.test';
const FRONT = 'http://localhost:4300';
let context: BrowserContext;
let page: Page;
let request: APIRequestContext;
let secret = '';
let papiersId = '';
const links: Record<string, string> = {};

interface Msg {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}
async function inbox(): Promise<Msg[]> {
  const r = await request.get(`${MAILPIT}/api/v1/messages`);
  return ((await r.json()) as { messages: Msg[] }).messages;
}
async function body(id: string): Promise<string> {
  const r = await request.get(`${MAILPIT}/api/v1/message/${id}`);
  return ((await r.json()) as { Text: string }).Text;
}
/** Dernier message reçu par une adresse (Mailpit liste le plus récent en premier). */
async function lastText(to: string): Promise<string> {
  await expect.poll(async () => (await inbox()).some((m) => m.To[0]?.Address === to)).toBe(true);
  const m = (await inbox()).find((x) => x.To[0]?.Address === to)!;
  return body(m.ID);
}
async function lastCode(to: string): Promise<string> {
  return /\b(\d{6})\b/.exec(await lastText(to))![1]!;
}
async function axeViolations(p: Page): Promise<string[]> {
  const r = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.length}`);
}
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
async function createFolder(p: Page, name: string) {
  await p.goto('/dossiers');
  await p.getByRole('button', { name: 'Nouveau dossier' }).click();
  const dialog = p.getByRole('dialog', { name: 'Nouveau dossier' });
  await dialog.getByLabel('Nom du dossier').fill(name);
  await dialog.getByRole('radio', { name: /Dossier générique|générique/i }).check();
  await dialog.getByRole('button', { name: 'Créer le dossier' }).click();
  await expect(p.getByRole('heading', { name, level: 1 })).toBeVisible();
}
async function openFolder(p: Page, name: string) {
  await p.goto('/dossiers');
  await p.getByRole('list', { name: 'Dossiers' }).getByRole('link', { name }).click();
  await expect(p.getByRole('heading', { name, level: 1 })).toBeVisible();
}
/** Les sessions d'administration expirent quand l'horloge saute : nouvelle connexion par mot de passe + Passkey. */
async function relogin(p: Page) {
  await p.goto('/connexion');
  await p.getByLabel('Adresse e-mail').fill(OWNER.email);
  await p.getByLabel('Mot de passe').fill(OWNER.password);
  await p.getByRole('button', { name: 'Continuer' }).click();
  await p.getByRole('button', { name: 'Utiliser une Passkey' }).click();
  await expect(p.getByRole('heading', { name: 'Dossiers', level: 1 })).toBeVisible();
}
async function addPerson(name: string, email: string) {
  await page.goto('/personnes');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await page.getByLabel('Nouvelle adresse (5 au plus)').fill(email);
  await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('code de vérification');
  const code = await lastCode(email);
  await page.getByLabel(`Code reçu pour ${email}`).fill(code);
  await page.getByRole('button', { name: /Vérifier/ }).click();
  await expect(page.getByText(`${email} — Lien actif`)).toBeVisible();
}
async function enter(url: string): Promise<{ ctx: BrowserContext; p: Page }> {
  const ctx = await context.browser()!.newContext({ baseURL: FRONT });
  const p = await ctx.newPage();
  await p.goto(url);
  await p.getByRole('button', { name: 'Ouvrir mon espace' }).click();
  return { ctx, p };
}

test.beforeAll(async ({ browser, playwright }) => {
  request = await playwright.request.newContext();
  await resetBackend(request);
  context = await browser.newContext({ baseURL: FRONT });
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

test('préparation : dossiers, document, personnes de confiance, droits par racine', async () => {
  await createFolder(page, 'Serveur maison');
  await page.getByLabel('Ajouter un document').setInputFiles({
    name: 'consignes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Contenu synthétique de test'),
  });
  await expect(page.getByRole('row', { name: /consignes\.txt/ })).toBeVisible();
  await page.getByLabel('Nouvelle personne de confiance').fill('Alice Exemple');
  await page.getByRole('button', { name: 'Ajouter la personne' }).click();
  await expect(page.locator('.choice', { hasText: 'Alice Exemple' })).toBeVisible();
  await page.getByLabel('Nouvelle personne de confiance').fill('Bob Exemple');
  await page.getByRole('button', { name: 'Ajouter la personne' }).click();
  await expect(page.locator('.choice', { hasText: 'Bob Exemple' })).toBeVisible();
  const alice = page.locator('.choice', { hasText: 'Alice Exemple' });
  await alice.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Enregistrer les droits' }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByText('Droits enregistrés.')).toBeVisible();

  await createFolder(page, 'Papiers');
  papiersId = page.url().split('/').pop()!;
  const bob = page.locator('.choice', { hasText: 'Bob Exemple' });
  await bob.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Enregistrer les droits' }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByText('Droits enregistrés.')).toBeVisible();

  await openFolder(page, 'Serveur maison');
  await page.getByRole('link', { name: 'Démarches préparées' }).click();
  await page.getByLabel('Titre', { exact: true }).fill('Prévenir la banque');
  await page.getByLabel('Échéance (jours après l’activation, facultatif)').fill('2');
  await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
  await expect(page.getByText('Démarche ajoutée.')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
});

test('adresses : code reçu par Mailpit, vérification, lien actif jamais affiché', async () => {
  await request.delete(`${MAILPIT}/api/v1/messages`);
  await page.goto('/personnes');
  expect(await axeViolations(page)).toEqual([]);
  await addPerson('Alice Exemple', ALICE);
  await addPerson('Bob Exemple', BOB);
  await expect(page.getByText('/acces#t=')).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  // Une adresse de personne de confiance ne peut pas servir d'adresse de test (isolation).
  await page.goto('/notifications');
  await page.getByLabel('Nouvelle adresse de test').fill(ALICE);
  await page.getByRole('button', { name: 'Ajouter' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
});

test('avant activation : le lien n’ouvre rien et l’API référent est fermée', async () => {
  const visitor = await context.browser()!.newContext({ baseURL: FRONT });
  const p = await visitor.newPage();
  await p.goto(`/acces#t=${'a'.repeat(43)}`);
  await expect(p).not.toHaveURL(/#t=/);
  await p.getByRole('button', { name: 'Ouvrir mon espace' }).click();
  await expect(p.getByRole('alert')).toBeVisible();
  await visitor.close();
  for (const path of [
    '/api/v1/referent/dashboard',
    '/api/v1/referent/folders',
    '/api/v1/referent/tasks',
  ]) {
    expect((await request.get(`${BACKEND}${path}`)).status(), path).toBe(401);
  }
  for (const path of ['/api/v1/trusted-users/x', '/api/v1/activations/latest/tasks']) {
    expect((await request.get(`${BACKEND}${path}`)).status(), path).toBe(401);
  }
});

test('activation du plan : chaque personne reçoit son propre lien', async () => {
  await page.goto('/notifications');
  await page.getByLabel('Nouvelle adresse de test').fill(TEST_BOX);
  await page.getByRole('button', { name: 'Ajouter' }).click();
  await page.getByLabel(`Code reçu par e-mail pour ${TEST_BOX}`).fill(await lastCode(TEST_BOX));
  await page.getByRole('button', { name: /Vérifier/ }).click();
  await expect(page.getByText(`${TEST_BOX} — vérifiée`)).toBeVisible();

  await page.goto('/continuite');
  await page.getByRole('button', { name: 'Armer le plan' }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByRole('status')).toContainText('armé');
  await request.delete(`${MAILPIT}/api/v1/messages`);

  // Quatre échéances (demande, deux relances, activation) : l'horloge du serveur de test avance, le worker passe à la demande.
  for (let i = 0; i < 12; i++) {
    await advance(request, 8 * 24 * 3600_000);
    await request.post(`${BACKEND}/__e2e/tick`);
    if ((await inbox()).some((m) => m.To[0]?.Address === ALICE)) break;
  }
  for (const [who, addr] of [
    ['alice', ALICE],
    ['bob', BOB],
  ] as const) {
    await expect
      .poll(async () => (await inbox()).some((m) => m.To[0]?.Address === addr))
      .toBe(true);
    const text = await lastText(addr);
    const m = /(http:\/\/localhost:4300\/acces#t=[A-Za-z0-9_-]+)/.exec(text);
    expect(m, `lien de ${who}`).not.toBeNull();
    links[who] = m![1]!;
  }
  expect(links['alice']).not.toBe(links['bob']);
});

test('accès référent : le lien seul n’ouvre rien, le bouton ouvre la session ; droits par racine', async () => {
  const { ctx, p } = await enter(links['alice']!);
  await expect(p).not.toHaveURL(/#t=/);
  await expect(p.getByRole('heading', { name: 'Bonjour Alice' })).toBeVisible();
  expect(await axeViolations(p)).toEqual([]);

  await p.getByRole('link', { name: 'Dossiers', exact: true }).click();
  await expect(p.getByRole('link', { name: 'Serveur maison' })).toBeVisible();
  await expect(p.getByText('Papiers')).toHaveCount(0);
  await p.getByRole('link', { name: 'Serveur maison' }).click();
  await expect(p.getByRole('link', { name: 'consignes.txt' })).toBeVisible();
  expect(await axeViolations(p)).toEqual([]);

  // Un identifiant de dossier d'une autre racine est refusé côté serveur (404, aucun détail).
  const denied = await p.request.get(`${FRONT}/api/v1/referent/folders/${papiersId}`);
  expect(denied.status()).toBe(404);
  expect(await denied.text()).not.toContain('Papiers');
  // Les routes d'administration restent fermées au cookie référent.
  expect((await p.request.get(`${FRONT}/api/v1/folders`)).status()).toBe(401);
  await ctx.close();

  const bob = await enter(links['bob']!);
  await bob.p.getByRole('link', { name: 'Dossiers', exact: true }).click();
  await expect(bob.p.getByRole('link', { name: 'Papiers' })).toBeVisible();
  await expect(bob.p.getByText('Serveur maison')).toHaveCount(0);
  await bob.ctx.close();
});

test('démarches : changement d’état, commentaire, démarche complémentaire', async () => {
  const { ctx, p } = await enter(links['alice']!);
  await p.getByRole('link', { name: 'Démarches', exact: true }).click();
  await p.getByRole('button', { name: 'Prévenir la banque' }).click();
  await p.getByLabel('Nouvel état de la démarche').selectOption('IN_PROGRESS');
  await p.getByRole('button', { name: 'Mettre à jour l’état' }).click();
  await expect(p.getByRole('status')).toContainText('État mis à jour.');
  await p.getByLabel('Commentaire').fill('Banque prévenue par téléphone.');
  await p.getByRole('button', { name: 'Commenter' }).click();
  await expect(p.getByText('Banque prévenue par téléphone.')).toBeVisible();
  expect(await axeViolations(p)).toEqual([]);

  await p.getByRole('link', { name: 'Dossiers', exact: true }).click();
  await p.getByRole('link', { name: 'Serveur maison' }).click();
  await p.getByLabel('Titre').fill('Appeler le notaire');
  await p.getByRole('button', { name: 'Ajouter', exact: true }).click();
  await expect(p.getByRole('link', { name: 'Appeler le notaire' })).toBeVisible();
  await ctx.close();
});

test('export : sans code refusé, puis archive après code à usage unique reçu par e-mail', async () => {
  const { ctx, p } = await enter(links['alice']!);
  const noCode = await p.request.post(`${FRONT}/api/v1/referent/exports`, {
    data: {},
    headers: { Origin: FRONT },
  });
  expect(noCode.status()).toBeGreaterThanOrEqual(400);

  await p.getByRole('link', { name: 'Export', exact: true }).click();
  expect(await axeViolations(p)).toEqual([]);
  await request.delete(`${MAILPIT}/api/v1/messages`);
  await p.getByRole('button', { name: 'Recevoir un code' }).click();
  await expect(p.getByRole('status')).toContainText('Code envoyé');
  await p.getByLabel('Code reçu par e-mail').fill(await lastCode(ALICE));
  await p.getByRole('button', { name: 'Valider' }).click();
  await expect(p.getByRole('status')).toContainText('Code validé');
  const [download] = await Promise.all([
    p.waitForEvent('download'),
    p.getByRole('button', { name: /Télécharger l’archive/ }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('export-documentaire.zip');
  const { createReadStream } = await import('node:fs');
  const chunks: Buffer[] = [];
  for await (const c of createReadStream((await download.path())!)) chunks.push(c as Buffer);
  const zip = Buffer.concat(chunks);
  expect(zip.subarray(0, 2).toString()).toBe('PK');
  const text = zip.toString('latin1');
  expect(text).toContain('consignes.txt');
  expect(text).not.toContain('Papiers');
  // Le code est à usage unique : un second export exige un nouveau code.
  const again = await p.request.post(`${FRONT}/api/v1/referent/exports`, {
    data: {},
    headers: { Origin: FRONT },
  });
  expect(again.status()).toBeGreaterThanOrEqual(400);
  await ctx.close();
});

test('révocation : sessions coupées, lien révoqué puis régénéré', async () => {
  const { ctx, p } = await enter(links['alice']!);
  await expect(p.getByRole('heading', { name: 'Bonjour Alice' })).toBeVisible();

  // L'horloge a avancé de plusieurs semaines : la session d'administration a expiré.
  await relogin(page);
  await page.goto('/personnes');
  await page.getByRole('button', { name: /Alice Exemple/ }).click();
  await page.getByRole('button', { name: 'Révoquer les sessions' }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByRole('status')).toContainText('révoquée');
  await p.goto('/referent/accueil');
  await expect(p.getByRole('heading', { name: 'Accès terminé' })).toBeVisible();
  expect(await axeViolations(p)).toEqual([]);
  await ctx.close();

  // Lien révoqué : même jeton, refus ; régénéré : l'ancien reste refusé.
  await page.getByRole('button', { name: /Révoquer le lien alice/ }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByText(`${ALICE} — Lien révoqué`)).toBeVisible();
  const visitor = await context.browser()!.newContext({ baseURL: FRONT });
  const v = await visitor.newPage();
  await v.goto(links['alice']!);
  await v.getByRole('button', { name: 'Ouvrir mon espace' }).click();
  await expect(v.getByRole('alert')).toBeVisible();
  await visitor.close();
  await page.getByRole('button', { name: /Régénérer le lien alice/ }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByText(`${ALICE} — Lien actif`)).toBeVisible();
  expect((await request.get(`${BACKEND}/api/v1/referent/session`)).status()).toBe(401);
});
