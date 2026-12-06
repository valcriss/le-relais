import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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

// Parcours du lot 7 : VRAI agent Go, commandes de fixture préautorisées (node), coffre local synthétique.
// Recette → exécution → archive chiffrée → vérification → téléchargement → clé → restauration hors console →
// partage temporaire → échec avec finalisation. Aucun destinataire ni agent de production.
test.describe.configure({ mode: 'serial' });

const FRONT = 'http://localhost:4300';
const AGENT_DIR = resolve(import.meta.dirname, '../../apps/agent');

let context: BrowserContext;
let page: Page;
let request: APIRequestContext;
let secret = '';
let bin = '';
let work = '';
let agent: ChildProcess | undefined;
let agentOutput = '';
let archiveName = '';
let shareUrl = '';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const node = process.execPath;
const script = (code: string) => [node, '-e', code];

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

function run(cmd: string, args: string[]): void {
  // Chemins relatifs au dossier de travail : le tar de Windows lit « C: » comme un hôte distant.
  execFileSync(cmd, args, { stdio: 'pipe', cwd: work });
}

async function newRecipe(opts: {
  name: string;
  command: string;
  disruptive?: { stop: string; start: string };
  encrypt: boolean;
}) {
  const form = page.getByRole('form', { name: 'Éditeur de recette' });
  await form.getByLabel('Nom de la recette').fill(opts.name);
  await form.getByLabel('Agent', { exact: true }).selectOption({ label: 'Serveur maison' });
  await form.getByRole('button', { name: 'Ajouter une étape de fichiers' }).click();
  await form.locator('#step-res-0').selectOption({ label: 'Documents de test' });
  await form.getByLabel('Exclusions (une par ligne, ex. *.tmp)').fill('*.tmp');
  if (opts.disruptive) {
    await form.getByRole('button', { name: 'Ajouter une commande' }).click();
    await form
      .locator('#step-cmd-1')
      .selectOption({ label: `${opts.disruptive.stop} (perturbante)` });
    await form.locator('#step-undo-1').selectOption({ label: opts.disruptive.start });
  }
  const idx = opts.disruptive ? 2 : 1;
  await form.getByRole('button', { name: 'Ajouter une commande' }).click();
  await form.locator(`#step-cmd-${idx}`).selectOption({ label: opts.command });
  await form.getByRole('checkbox', { name: /Coffre/ }).check();
  const encrypt = form.getByRole('checkbox', { name: /Chiffrer/ });
  if (opts.encrypt) await encrypt.check();
  else await encrypt.uncheck();
  await form.getByRole('checkbox', { name: /Autoriser le partage/ }).check();
  await form.getByRole('button', { name: 'Créer la recette' }).click();
  await expect(page.getByRole('row', { name: new RegExp(opts.name) })).toBeVisible();
}

test.beforeAll(async ({ browser, playwright }) => {
  test.setTimeout(240_000);
  request = await playwright.request.newContext();
  await resetBackend(request);

  work = mkdtempSync(join(tmpdir(), 'relais-e2e-recipes-'));
  const root = join(work, 'docs');
  mkdirSync(join(root, 'sous-dossier'), { recursive: true });
  // Le coffre est un répertoire déclaré par l'administrateur de l'hôte : l'agent ne le crée pas.
  mkdirSync(join(work, 'coffre'), { recursive: true });
  writeFileSync(join(root, 'notes.txt'), '0123456789');
  writeFileSync(join(root, 'brouillon.tmp'), 'exclu');
  writeFileSync(join(root, 'sous-dossier', 'interieur.txt'), 'dans le sous-dossier');
  const env = process.platform === 'win32' ? { SystemRoot: process.env['SystemRoot'] ?? '' } : {};
  const events = join(work, 'evenements.log');
  const append = (w: string) =>
    script(`require('fs').appendFileSync(${JSON.stringify(events)}, ${JSON.stringify(w + '\n')})`);
  writeFileSync(
    join(work, 'policy.json'),
    JSON.stringify({
      resources: [
        { id: 'docs', kind: 'files', label: 'Documents de test', root },
        { id: 'coffre', kind: 'archives', label: 'Coffre de test', root: join(work, 'coffre') },
      ],
      commands: [
        {
          id: 'export-ok',
          label: 'Export de test',
          argv: script(`process.stdout.write('CREATE TABLE exemple (id integer);\\n')`),
          env,
          timeoutSec: 60,
          output: 'stdout',
        },
        {
          id: 'export-ko',
          label: 'Export en échec',
          argv: script(`process.stderr.write('echec simule'); process.exit(3)`),
          env,
          timeoutSec: 60,
          output: 'stdout',
        },
        {
          id: 'arret',
          label: 'Arrêt simulé',
          argv: append('arret'),
          env,
          timeoutSec: 60,
          disruptive: true,
        },
        {
          id: 'demarrage',
          label: 'Démarrage simulé',
          argv: append('demarrage'),
          env,
          timeoutSec: 60,
        },
      ],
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

test('agent enrôlé et destination d’archives déclarée', async () => {
  await page.goto('/agents');
  await page.getByLabel('Nom de l’agent').fill('Serveur maison');
  await page.getByRole('button', { name: 'Créer un jeton d’enrôlement' }).click();
  await answerReauthIfAsked(page);
  const token = (await page.locator('#enroll-token').textContent())!.trim();
  const url = (await page.locator('#enroll-url').textContent())!.trim();
  const ca = (await page.locator('#enroll-ca').textContent())!.trim();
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
  await expect
    .poll(
      async () => {
        await page.reload();
        return (await page.getByRole('row', { name: /Serveur maison/ }).textContent()) ?? '';
      },
      { timeout: 60_000 },
    )
    .toContain('En ligne');

  const form = page.getByRole('form', { name: 'Ajouter une destination' });
  // Le formulaire n'apparaît qu'une fois les ressources de l'agent connues (premier battement accepté).
  await expect
    .poll(
      async () => {
        await page.reload();
        return form.waitFor({ timeout: 5000 }).then(
          () => 1,
          () => 0,
        );
      },
      { timeout: 30_000 },
    )
    .toBe(1);
  await form.getByLabel('Nom de la destination').fill('Coffre');
  await form.getByLabel('Agent', { exact: true }).selectOption({ label: 'Serveur maison' });
  await form.getByLabel('Répertoire d’archives').selectOption({ label: 'Coffre de test' });
  await form.getByRole('button', { name: 'Ajouter la destination' }).click();
  await expect(page.getByText('Coffre — Serveur maison')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
});

test('recette : création, exécution suivie, archive chiffrée vérifiée', async () => {
  await page.goto('/dossiers');
  await page.getByRole('button', { name: 'Nouveau dossier' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nouveau dossier' });
  await dialog.getByLabel('Nom du dossier').fill('Sauvegardes');
  await dialog.getByRole('radio', { name: /Dossier générique|générique/i }).check();
  await dialog.getByRole('button', { name: 'Créer le dossier' }).click();
  await expect(page.getByRole('heading', { name: 'Sauvegardes', level: 1 })).toBeVisible();

  await newRecipe({ name: 'Export nocturne', command: 'Export de test', encrypt: true });
  expect(await axeViolations(page)).toEqual([]);

  const row = page.getByRole('row', { name: /Export nocturne/ });
  await row.getByRole('button', { name: /Lancer/ }).click();
  await page
    .getByRole('dialog', { name: 'Lancer la sauvegarde' })
    .getByRole('button', { name: 'Lancer' })
    .click();
  await answerReauthIfAsked(page);
  const job = page.getByRole('region', { name: /Exécution du/ }).first();
  await expect(job).toContainText('Réussie', { timeout: 60_000 });
  await expect(job).toContainText('terminée');

  const archives = page.getByRole('table', { name: 'Archives de ce dossier' });
  const arow = archives.getByRole('row', { name: /Export nocturne/ });
  await expect(arow).toContainText('Chiffrée');
  await expect(arow).toContainText('Conforme');
  archiveName = ((await arow.locator('td').first().textContent()) ?? '').match(
    /[A-Za-z0-9-]+\.tar\.gz(?:\.enc)?/,
  )![0];
  expect(archiveName).toMatch(/\.tar\.gz\.enc$/);
  await arow.getByRole('button', { name: /Vérifier/ }).click();
  await expect(arow).toContainText('Conforme');
  expect(await axeViolations(page)).toEqual([]);
});

test('restauration hors console : clé exportée, déchiffrement, extraction, empreintes', async () => {
  const arow = page
    .getByRole('table', { name: 'Archives de ce dossier' })
    .getByRole('row', { name: /Export nocturne/ });
  await arow.getByRole('button', { name: /Clé/ }).click();
  await answerReauthIfAsked(page);
  const key = ((await page.locator('code').first().textContent()) ?? '').trim();
  expect(key).toMatch(/^[A-Za-z0-9+/=]{40,}$/);

  const stored = join(work, 'coffre', archiveName);
  const keyFile = join(work, 'cle.txt');
  writeFileSync(keyFile, key, { mode: 0o600 });
  const plain = join(work, 'restauree.tar.gz');
  run(bin, ['decrypt', '--key-file', keyFile, stored, plain]);
  const out = join(work, 'restauration');
  mkdirSync(out, { recursive: true });
  run('tar', ['-xzf', 'restauree.tar.gz', '-C', 'restauration']);
  expect(readdirSync(out).sort()).toEqual([
    'README.md',
    'checksums.sha256',
    'commands',
    'files',
    'manifest.json',
  ]);
  for (const line of readFileSync(join(out, 'checksums.sha256'), 'utf8').trim().split('\n')) {
    const [sum, name] = line.split('  ') as [string, string];
    expect(sha(readFileSync(join(out, name))), name).toBe(sum);
  }
  const files = join(work, 'restauration-fichiers');
  mkdirSync(files, { recursive: true });
  run('tar', [
    '-xzf',
    `restauration/files/${readdirSync(join(out, 'files'))[0]!}`,
    '-C',
    'restauration-fichiers',
  ]);
  expect(readFileSync(join(files, 'notes.txt'), 'utf8')).toBe('0123456789');
  expect(readFileSync(join(files, 'sous-dossier', 'interieur.txt'), 'utf8')).toBe(
    'dans le sous-dossier',
  );
  expect(readdirSync(files)).not.toContain('brouillon.tmp');
  // Jamais de clé ni de chemin source dans la sortie de l'agent.
  expect(agentOutput).not.toContain(key);
});

test('partage temporaire : lien affiché une fois, téléchargement, révocation', async () => {
  const arow = page
    .getByRole('table', { name: 'Archives de ce dossier' })
    .getByRole('row', { name: /Export nocturne/ });
  await arow.getByRole('button', { name: /Partager/ }).click();
  await page.getByLabel('Téléchargements (10 max)').fill('2');
  await page.getByRole('button', { name: 'Créer un lien' }).click();
  await answerReauthIfAsked(page);
  const note = page.getByText(/Lien de partage/);
  await expect(note).toBeVisible();
  shareUrl = ((await note.locator('code').textContent()) ?? '').trim();
  expect(shareUrl).toMatch(/\/api\/v1\/share\/[A-Za-z0-9_-]+\/download$/);
  expect(await axeViolations(page)).toEqual([]);

  const anonymous = await request.get(shareUrl.replace(/^https?:\/\/[^/]+/, FRONT));
  expect(anonymous.status()).toBe(200);
  expect(sha(Buffer.from(await anonymous.body()))).toBe(
    sha(readFileSync(join(work, 'coffre', archiveName))),
  );

  await page.getByRole('button', { name: 'Révoquer ce lien' }).click();
  await expect(page.getByText('Révoqué')).toBeVisible();
  const refused = await request.get(shareUrl.replace(/^https?:\/\/[^/]+/, FRONT));
  expect(refused.status()).toBe(404);
});

test('échec d’une commande perturbante : rétablissement toujours exécuté, aucune archive', async () => {
  await page.reload();
  await newRecipe({
    name: 'Export fragile',
    command: 'Export en échec',
    disruptive: { stop: 'Arrêt simulé', start: 'Démarrage simulé' },
    encrypt: false,
  });
  const row = page.getByRole('row', { name: /Export fragile/ });
  await expect(row).toContainText('Perturbante');
  await row.getByRole('button', { name: /Lancer/ }).click();
  await page
    .getByRole('dialog', { name: 'Lancer la sauvegarde' })
    .getByRole('button', { name: 'Lancer' })
    .click();
  await answerReauthIfAsked(page);
  const job = page.getByRole('region', { name: /Exécution du/ }).first();
  await expect(job).toContainText('Échec', { timeout: 60_000 });
  await expect(job).toContainText('une commande a échoué');
  const events = readFileSync(join(work, 'evenements.log'), 'utf8').trim().split('\n');
  expect(events).toEqual(['arret', 'demarrage']);
  await expect(
    page
      .getByRole('table', { name: 'Archives de ce dossier' })
      .getByRole('row', { name: /Export fragile/ }),
  ).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
});

test('refus d’accès : sans session, aucune recette, archive ni lien administré', async () => {
  const anonymous = await context.browser()!.newContext({ baseURL: FRONT });
  for (const path of [
    '/api/v1/destinations',
    '/api/v1/archives/00000000-0000-0000-0000-000000000000/download',
    '/api/v1/recipes/00000000-0000-0000-0000-000000000000/jobs',
    '/api/v1/jobs/00000000-0000-0000-0000-000000000000',
  ]) {
    expect([401, 403]).toContain((await anonymous.request.get(path)).status());
  }
  await anonymous.close();
});
