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
  addAuthenticator,
  fillSetupAccount,
  freshTotp,
  resetBackend,
} from './auth.helpers';

// Parcours du lot 4 : adresse de test, cycle simulé complet, confirmation publique, plan réel.
// Tout part vers Mailpit ; données exclusivement synthétiques ; aucun destinataire ni agent réels.
test.describe.configure({ mode: 'serial' });

const TEST_BOX = 'boite-test@exemple.test';
let context: BrowserContext;
let page: Page;
let request: APIRequestContext;
let secret = '';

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

test.beforeAll(async ({ browser, playwright }) => {
  request = await playwright.request.newContext();
  await resetBackend(request);
  await request.delete(`${MAILPIT}/api/v1/messages`);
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

test('simulation refusée tant qu’aucune adresse de test n’est vérifiée', async () => {
  await page.goto('/simulations');
  await expect(page.getByText('Aucune simulation')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole('button', { name: 'Lancer' }).click();
  await expect(page.getByRole('alert')).toContainText(/adresse de test/i);
});

test('adresse de test : code reçu par Mailpit, vérification', async () => {
  await page.goto('/notifications');
  await page.getByLabel('Nouvelle adresse de test').fill(TEST_BOX);
  await page.getByRole('button', { name: 'Ajouter' }).click();
  await expect(page.getByRole('status')).toContainText('code de vérification');
  await expect
    .poll(async () => (await inbox()).some((m) => m.To[0]?.Address === TEST_BOX))
    .toBe(true);
  const mail = (await inbox()).find((m) => m.To[0]?.Address === TEST_BOX)!;
  const code = /\b(\d{6})\b/.exec(await body(mail.ID))![1]!;
  await page.getByLabel(`Code reçu par e-mail pour ${TEST_BOX}`).fill(code);
  await page.getByRole('button', { name: /Vérifier/ }).click();
  await expect(page.getByText(`${TEST_BOX} — vérifiée`)).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
});

test('cycle complet simulé : trois messages vers l’adresse de test seule, puis activation fictive', async () => {
  await request.delete(`${MAILPIT}/api/v1/messages`);
  await page.goto('/simulations');
  await page.getByRole('button', { name: 'Lancer' }).click();
  await expect(page.getByRole('heading', { name: 'Simulation en cours' })).toBeVisible();
  await expect(page.getByText(TEST_BOX).first()).toBeVisible();

  const advance = page.getByRole('button', { name: 'Avancer jusqu’à la prochaine échéance' });
  await advance.click();
  await expect(page.getByText('Confirmation demandée').first()).toBeVisible();
  await advance.click();
  await expect(page.getByText('Première relance').first()).toBeVisible();
  await advance.click();
  await expect(page.getByText('Seconde relance').first()).toBeVisible();
  await advance.click();
  await expect(page.getByText('Continuité active').first()).toBeVisible();

  const msgs = await inbox();
  expect(msgs.length).toBeGreaterThanOrEqual(3);
  for (const m of msgs) {
    expect(m.To.map((t) => t.Address)).toEqual([TEST_BOX]);
    expect(m.Subject).toMatch(/^\[SIMULATION\]/);
  }
  expect(await axeViolations(page)).toEqual([]);

  // Le plan réel n'a jamais bougé : toujours désarmé.
  await page.goto('/continuite');
  await expect(page.getByText('Plan non armé').first()).toBeVisible();
});

test('confirmation publique de simulation : le lien seul ne confirme rien, le bouton oui', async () => {
  await page.goto('/simulations');
  await page.getByRole('button', { name: 'Lancer' }).click();
  await expect(page.getByRole('heading', { name: 'Simulation en cours' })).toBeVisible();
  await request.delete(`${MAILPIT}/api/v1/messages`);
  await page.getByRole('button', { name: 'Avancer jusqu’à la prochaine échéance' }).click();
  await expect.poll(async () => (await inbox()).length).toBeGreaterThan(0);
  const text = await body((await inbox())[0]!.ID);
  const url = /(http:\/\/localhost:4300\/simulation\/confirmation#t=[A-Za-z0-9_-]+)/.exec(
    text,
  )![1]!;

  const visitor = await context.browser()!.newContext();
  const anon = await visitor.newPage();
  await anon.goto(url);
  await expect(anon.getByRole('heading', { name: /Simulation/ })).toBeVisible();
  expect(anon.url()).not.toContain('#t=');
  expect(await axeViolations(anon)).toEqual([]);
  await anon.getByRole('button', { name: 'Je confirme ma présence' }).click();
  await expect(anon.getByRole('status')).toContainText('confirmée');
  await visitor.close();

  // Un jeton de simulation n'est jamais accepté par la confirmation réelle (SIM-010).
  const token = url.split('#t=')[1]!;
  const real = await request.post(`${BACKEND}/api/v1/confirmation`, {
    data: { token },
    headers: { Origin: 'http://localhost:4300' },
  });
  expect(real.status()).toBeGreaterThanOrEqual(400);
});

test('plan réel : armement sensible, réglages, confirmation manuelle', async () => {
  await page.goto('/continuite');
  await expect(page.getByText('Plan non armé').first()).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole('button', { name: 'Armer le plan' }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByRole('status')).toContainText('armé');
  await expect(page.getByText('Veille').first()).toBeVisible();

  await page.getByLabel('N : jours sans confirmation avant la demande').fill('45');
  await page.getByRole('button', { name: 'Enregistrer les réglages' }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByRole('status')).toContainText('Réglages enregistrés');

  await page.getByRole('button', { name: 'Confirmer ma présence' }).click();
  await answerReauthIfAsked(page);
  await expect(page.getByRole('status')).toContainText('Présence confirmée');
});

test('refus d’accès : sans session, l’API de continuité et des simulations est fermée', async () => {
  for (const [method, path] of [
    ['GET', '/api/v1/continuity'],
    ['GET', '/api/v1/simulations'],
    ['GET', '/api/v1/notifications/templates'],
    ['GET', '/api/v1/notifications/deliveries'],
  ] as const) {
    const r = await request.fetch(`${BACKEND}${path}`, { method });
    expect(r.status(), `${method} ${path}`).toBe(401);
  }
});
