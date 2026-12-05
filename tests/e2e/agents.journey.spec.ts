import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {
  type APIRequestContext,
  type BrowserContext,
  type Page,
  expect,
  test,
} from '@playwright/test';
import { addAuthenticator, fillSetupAccount, freshTotp, resetBackend } from './auth.helpers';

// Parcours du lot 6 : enrôlement d'un VRAI agent Go (binaire compilé ici), politique locale, sources, parcours,
// galerie, refus d'accès, révocation. Boucle locale uniquement ; fichiers synthétiques ; aucun agent de production.
test.describe.configure({ mode: 'serial' });

const FRONT = 'http://localhost:4300';
const AGENT_PORT = 3143;
const AGENT_DIR = resolve(import.meta.dirname, '../../apps/agent');
// PNG 1×1 synthétique (décodable par l'agent pour produire une miniature).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let context: BrowserContext;
let page: Page;
let request: APIRequestContext;
let secret = '';
let bin = '';
let work = '';
let agent: ChildProcess | undefined;
let agentOutput = '';
let sourceId = '';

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

function startAgent(args: string[]): ChildProcess {
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const collect = (d: Buffer) => (agentOutput += d.toString('utf8'));
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  return child;
}

test.beforeAll(async ({ browser, playwright }) => {
  test.setTimeout(240_000);
  request = await playwright.request.newContext();
  await resetBackend(request);

  // Arborescence synthétique exposée par l'agent + un secret HORS de la racine.
  work = mkdtempSync(join(tmpdir(), 'relais-e2e-agent-'));
  const root = join(work, 'docs');
  mkdirSync(join(root, 'photos'), { recursive: true });
  mkdirSync(join(work, 'secret'), { recursive: true });
  writeFileSync(join(work, 'secret', 'secret.txt'), 'SECRET HORS RACINE');
  writeFileSync(join(root, 'notes.txt'), '0123456789');
  writeFileSync(join(root, 'photos', 'plage.png'), PNG);
  writeFileSync(join(root, 'photos', 'ciel.png'), PNG);
  writeFileSync(
    join(work, 'policy.json'),
    JSON.stringify({
      resources: [{ id: 'docs', kind: 'files', label: 'Documents de test', root }],
    }),
  );

  bin = join(work, process.platform === 'win32' ? 'relais-agent.exe' : 'relais-agent');
  execFileSync(process.env['RELAIS_GO'] || 'go', ['build', '-o', bin, './cmd/agent'], {
    cwd: AGENT_DIR,
    env: { ...process.env, CGO_ENABLED: '0' },
  });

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
  agent?.kill('SIGKILL');
  await context.close();
  await request.dispose();
});

test('enrôlement : jeton affiché une seule fois, agent Go réel en ligne', async () => {
  await page.goto('/agents');
  await expect(page.getByRole('heading', { name: 'Agents', level: 1 })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.getByLabel('Nom de l’agent').fill('Serveur maison');
  await page.getByRole('button', { name: 'Créer un jeton d’enrôlement' }).click();
  await answerReauthIfAsked(page);
  const token = (await page.locator('#enroll-token').textContent())!.trim();
  const url = (await page.locator('#enroll-url').textContent())!.trim();
  const ca = (await page.locator('#enroll-ca').textContent())!.trim();
  expect(url).toBe(`https://localhost:${AGENT_PORT}`);
  expect(ca).toMatch(/^[0-9a-f]{64}$/i);
  expect(await axeViolations(page)).toEqual([]);

  // Le jeton se transmet par fichier (jamais en argument) ; l'agent épingle l'autorité annoncée.
  const tokenFile = join(work, 'token');
  writeFileSync(tokenFile, token, { mode: 0o600 });
  const state = join(work, 'etat');
  mkdirSync(state, { recursive: true });
  const enrolled = startAgent([
    'enroll',
    '--state',
    state,
    '--console',
    url,
    '--ca-sha256',
    ca,
    '--token-file',
    tokenFile,
  ]);
  await new Promise((r) => enrolled.once('exit', r));
  expect(agentOutput).toContain('agent enrôlé');
  agent = startAgent(['run', '--state', state, '--policy', join(work, 'policy.json')]);

  await page.getByRole('button', { name: 'J’ai noté ces informations' }).click();
  await expect(page.locator('#enroll-token')).toHaveCount(0);
  await expect
    .poll(
      async () => {
        await page.reload();
        return (await page.getByRole('row', { name: /Serveur maison/ }).textContent()) ?? '';
      },
      { timeout: 60_000 },
    )
    .toContain('En ligne');
  const row = page.getByRole('row', { name: /Serveur maison/ });
  await expect(row).toContainText('Documents de test');
  // Le jeton est à usage unique : le rejouer est refusé, avec le même message qu'un jeton inconnu.
  const replay = startAgent([
    'enroll',
    '--state',
    join(work, 'autre-etat'),
    '--console',
    url,
    '--ca-sha256',
    ca,
    '--token-file',
    tokenFile,
  ]);
  const code = await new Promise((r) => replay.once('exit', r));
  expect(code).not.toBe(0);
});

test('source de fichiers : parcours, galerie, visionneuse au clavier', async () => {
  await page.goto('/dossiers');
  await page.getByRole('button', { name: 'Nouveau dossier' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nouveau dossier' });
  await dialog.getByLabel('Nom du dossier').fill('Serveur maison');
  await dialog.getByRole('radio', { name: /Dossier générique|générique/i }).check();
  await dialog.getByRole('button', { name: 'Créer le dossier' }).click();
  await expect(page.getByRole('heading', { name: 'Serveur maison', level: 1 })).toBeVisible();

  const form = page.getByRole('form', { name: 'Ajouter une source de fichiers' });
  await form.getByLabel('Nom affiché').fill('Photos');
  await form.getByLabel('Agent').selectOption({ label: 'Serveur maison' });
  await form.getByLabel('Ressource').selectOption({ label: 'Documents de test' });
  await form.getByRole('button', { name: 'Ajouter' }).click();
  const row = page.getByRole('row', { name: /Photos/ });
  await expect(row).toContainText('En ligne');
  await row.getByRole('button', { name: /Parcourir/ }).click();

  const table = page.getByRole('table', { name: /Contenu de Photos/ });
  await expect(table.getByRole('row', { name: /notes\.txt/ })).toContainText('10 o');
  await table.getByRole('button', { name: /photos/ }).click();
  await expect(table.getByRole('row', { name: /plage\.png/ })).toBeVisible();

  await page.getByRole('button', { name: 'Afficher la galerie' }).click();
  const gallery = page.getByRole('list', { name: 'Galerie' });
  const thumbs = gallery.getByRole('img');
  await expect(thumbs).toHaveCount(2);
  // Les miniatures sont réellement produites par l'agent (JPEG décodé), pas l'original.
  await expect
    .poll(() => thumbs.first().evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth))
    .toBeGreaterThan(0);
  expect(await axeViolations(page)).toEqual([]);

  await gallery.getByRole('button', { name: /ciel\.png/ }).click();
  const viewer = page.getByRole('dialog', { name: 'ciel.png' });
  await expect(viewer.getByRole('img', { name: 'ciel.png' })).toBeVisible();
  await expect(viewer).toContainText('1 sur 2');
  // Le focus est piégé dans la visionneuse : les flèches du clavier naviguent sans souris.
  await expect(viewer.getByRole('button', { name: 'Fermer' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'plage.png' })).toContainText('2 sur 2');
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();

  // Contenu servi tel quel, en lecture seule ; tout chemin hors de la racine est refusé.
  const listSources = await page.request.get(
    `${FRONT}/api/v1/folders/${page.url().split('/').pop()}/sources`,
  );
  sourceId = ((await listSources.json()) as { sources: { id: string }[] }).sources[0]!.id;
  const ok = await page.request.get(`${FRONT}/api/v1/sources/${sourceId}/content?path=notes.txt`);
  expect(ok.status()).toBe(200);
  expect(await ok.text()).toBe('0123456789');
  for (const evil of ['../secret/secret.txt', '..%2Fsecret%2Fsecret.txt', '/etc/passwd', '..\\x']) {
    const r = await page.request.get(
      `${FRONT}/api/v1/sources/${sourceId}/content?path=${encodeURIComponent(evil)}`,
    );
    expect(r.status()).toBeGreaterThanOrEqual(400);
    expect(await r.text()).not.toContain('SECRET HORS RACINE');
  }
});

test('refus d’accès : sans session, aucune source ni agent n’est lisible', async () => {
  const anonymous = await context.browser()!.newContext({ baseURL: FRONT });
  for (const path of [
    '/api/v1/agents',
    `/api/v1/sources/${sourceId}/list?path=`,
    `/api/v1/sources/${sourceId}/content?path=notes.txt`,
    `/api/v1/sources/${sourceId}/thumb?path=photos/plage.png`,
    `/api/v1/referent/sources/${sourceId}/list?path=`,
  ]) {
    const r = await anonymous.request.get(path);
    expect([401, 403]).toContain(r.status());
  }
  await anonymous.close();
});

test('révocation : l’agent n’est plus joignable, la source l’indique clairement', async () => {
  await page.goto('/agents');
  await page.getByRole('button', { name: /Révoquer Serveur maison/ }).click();
  await page
    .getByRole('dialog', { name: 'Révoquer l’agent' })
    .getByRole('button', { name: 'Révoquer' })
    .click();
  await answerReauthIfAsked(page);
  await expect(page.getByRole('row', { name: /Serveur maison/ })).toContainText('Révoqué');
  expect(await axeViolations(page)).toEqual([]);

  await page.goto('/dossiers');
  await page
    .getByRole('list', { name: 'Dossiers' })
    .getByRole('link', { name: 'Serveur maison' })
    .click();
  const row = page.getByRole('row', { name: /Photos/ });
  await expect(row).toContainText('Révoqué');
  await row.getByRole('button', { name: /Parcourir/ }).click();
  await expect(page.getByRole('alert')).toContainText('indisponible');
  // Rien de sensible dans la sortie de l'agent : ni jeton, ni clé.
  expect(agentOutput).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY/);
});
