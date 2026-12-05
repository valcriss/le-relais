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
  OWNER,
  addAuthenticator,
  advance,
  credentialCount,
  fillSetupAccount,
  freshTotp,
  mails,
  resetBackend,
  state,
  type VirtualAuthenticator,
} from './auth.helpers';

// Parcours réel de bout en bout (base de test, Mailpit, authentificateur WebAuthn virtuel). Les étapes
// partagent l'état de l'installation : exécution sérialisée dans un contexte de navigateur unique.
test.describe.configure({ mode: 'serial' });

let context: BrowserContext;
let page: Page;
let request: APIRequestContext;
let authenticator: VirtualAuthenticator;
let secret = '';
let codes: string[] = [];

async function axeViolations(p: Page): Promise<string[]> {
  const r = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.length}`);
}

async function passwordStep(p: Page, password = OWNER.password) {
  await p.goto('/connexion');
  await p.getByLabel('Adresse e-mail').fill(OWNER.email);
  await p.getByLabel('Mot de passe').fill(password);
  await p.getByRole('button', { name: 'Continuer' }).click();
}

async function logout(p: Page) {
  await p.getByRole('link', { name: 'Déconnexion' }).click();
  await expect(p).toHaveURL(/\/connexion$/);
}

async function answerReauth(p: Page) {
  const dialog = p.getByRole('dialog', { name: 'Confirmer votre identité' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Code TOTP à 6 chiffres').fill(await freshTotp(request, secret));
  await dialog.getByRole('button', { name: 'Confirmer' }).click();
  await expect(dialog).toBeHidden();
}

test.beforeAll(async ({ browser, playwright }) => {
  request = await playwright.request.newContext();
  await resetBackend(request);
  context = await browser.newContext({ baseURL: 'http://localhost:4300' });
  page = await context.newPage();
  authenticator = await addAuthenticator(context, page);
});
test.afterAll(async () => {
  await context.close();
  await request.dispose();
});

test('avant installation : / mène à l’assistant et refuse les saisies invalides', async () => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/installation$/);
  await expect(page.getByRole('heading', { name: 'Créer le propriétaire' })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // Jeton d'installation erroné : refus, aucun propriétaire créé.
  await fillSetupAccount(page, { token: 'mauvais-jeton' });
  await page.getByRole('button', { name: 'Continuer' }).click();
  await expect(page.getByRole('alert')).toContainText('Accès refusé');
  expect((await state(request)).owners).toBe(0);

  // Confirmation différente.
  await page.getByLabel('Jeton d’installation').fill('jeton-installation-e2e-synthetique');
  await page.getByLabel('Confirmation du mot de passe').fill('autre mot de passe long');
  await page.getByRole('button', { name: 'Continuer' }).click();
  await expect(page.getByRole('alert')).toContainText('confirmation');
});

test('installation complète : compte, TOTP, Passkey, codes de récupération, fin', async () => {
  await page.goto('/installation');
  await fillSetupAccount(page);
  await page.getByRole('button', { name: 'Continuer' }).click();

  // Étape 2 : TOTP. Un code faux est refusé, puis le bon est accepté.
  await expect(page.getByRole('heading', { name: 'Application d’authentification' })).toBeFocused();
  await expect(page.getByAltText('Code QR d’enrôlement TOTP')).toBeVisible();
  secret = (await page.getByTestId('totp-secret').textContent())!.trim();
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
  await page.getByLabel('Code TOTP à 6 chiffres').fill('000000');
  await page.getByRole('button', { name: 'Valider le code' }).click();
  await expect(page.getByRole('alert')).toContainText('invalides');
  await page.getByLabel('Code TOTP à 6 chiffres').fill(await freshTotp(request, secret));
  await page.getByRole('button', { name: 'Valider le code' }).click();

  // Étape 3 : Passkey obligatoire (« Continuer » inactif tant qu'aucune n'est enregistrée).
  await expect(page.getByRole('heading', { name: 'Enregistrer une Passkey' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Continuer' })).toBeDisabled();
  await page.getByLabel('Nom de la Passkey (facultatif)').fill('Clé du bureau');
  await page.getByRole('button', { name: 'Enregistrer une Passkey' }).click();
  await expect(page.getByRole('list', { name: 'Passkeys enregistrées' })).toContainText(
    'Clé du bureau',
  );
  expect(await credentialCount(authenticator)).toBe(1);
  await page.getByRole('button', { name: 'Continuer' }).click();

  // Étape 4 : dix codes affichés une seule fois ; la fin exige la confirmation de conservation.
  await expect(page.getByRole('heading', { name: 'Codes de récupération' })).toBeFocused();
  await page.getByRole('button', { name: 'Générer les codes' }).click();
  const items = page.getByRole('list', { name: 'Codes de récupération' }).getByRole('listitem');
  await expect(items).toHaveCount(10);
  codes = (await items.allTextContents()).map((t) => t.trim());
  expect(new Set(codes).size).toBe(10);
  const finish = page.getByRole('button', { name: 'Terminer l’installation' });
  await expect(finish).toBeDisabled();
  expect(await axeViolations(page)).toEqual([]);
  await page.getByLabel('J’ai conservé ces codes en lieu sûr.').check();
  await finish.click();

  await expect(page).toHaveURL(/\/dossiers$/);
  await expect(page.getByRole('heading', { name: 'Dossiers', level: 1 })).toBeVisible();
  // Le Centre de sécurité n'est plus la page d'arrivée : on y accède explicitement.
  await page.goto('/securite');
  await expect(page.getByRole('heading', { name: 'Centre de sécurité' })).toBeVisible();
  const s = await state(request);
  expect(s).toMatchObject({ owners: 1, completeOwners: 1, passkeys: 1, recoveryCodes: 10 });
});

test('après succès : l’assistant est définitivement fermé (page, API, redémarrage du navigateur)', async () => {
  await page.goto('/installation');
  await expect(page).toHaveURL(/\/connexion$|\/dossiers$/);
  // API directe : 404 même avec le bon jeton.
  const direct = await request.post(`${BACKEND}/api/v1/setup/start`, {
    data: {
      setupToken: 'jeton-installation-e2e-synthetique',
      ...OWNER,
      passwordConfirmation: OWNER.password,
      password: OWNER.password,
    },
    headers: { origin: 'http://localhost:4300' },
  });
  expect(direct.status()).toBe(404);
  const status = await request.get(`${BACKEND}/api/v1/setup/status`);
  expect(await status.json()).toEqual({ closed: true });
});

test('connexion : mot de passe erroné, puis TOTP erroné, puis succès avec notification', async () => {
  await logout(page);
  await passwordStep(page, 'mauvais mot de passe');
  await expect(page.getByRole('alert')).toContainText('Identifiants ou code invalides');
  await passwordStep(page);
  await page.getByLabel('Code TOTP à 6 chiffres').fill('123456');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('alert')).toContainText('invalides');
  expect(await axeViolations(page)).toEqual([]);
  await page.getByLabel('Code TOTP à 6 chiffres').fill(await freshTotp(request, secret));
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: 'Dossiers', level: 1 })).toBeVisible();
  // Le Centre de sécurité n'est plus la page d'arrivée : on y accède explicitement.
  await page.goto('/securite');
  await expect(page.getByRole('heading', { name: 'Centre de sécurité' })).toBeVisible();

  // Notification de nouvelle connexion : reçue par Mailpit (et par lui seul), sans secret.
  await expect.poll(async () => (await mails(request)).length).toBeGreaterThan(0);
  const [mail] = await mails(request);
  expect(mail?.Subject).toContain('nouvelle connexion');
  expect(mail?.To[0]?.Address).toBe(OWNER.email);

  // L'historique affiche les échecs et la réussite.
  await expect(
    page.getByRole('table', { name: 'Dernières tentatives de connexion' }),
  ).toContainText('Échec');
});

test('connexion par Passkey avec vérification utilisateur ; refus si la vérification échoue', async () => {
  await logout(page);
  await passwordStep(page);
  await authenticator.cdp.send('WebAuthn.setUserVerified', {
    authenticatorId: authenticator.id,
    isUserVerified: false,
  });
  await page.getByRole('button', { name: 'Utiliser une Passkey' }).click();
  await expect(page.getByRole('alert')).toContainText('annulée ou expirée');
  await authenticator.cdp.send('WebAuthn.setUserVerified', {
    authenticatorId: authenticator.id,
    isUserVerified: true,
  });
  await page.getByRole('button', { name: 'Utiliser une Passkey' }).click();
  await expect(page.getByRole('heading', { name: 'Dossiers', level: 1 })).toBeVisible();
  // Le Centre de sécurité n'est plus la page d'arrivée : on y accède explicitement.
  await page.goto('/securite');
  await expect(page.getByRole('heading', { name: 'Centre de sécurité' })).toBeVisible();
});

test('code de secours : accepté une fois, refusé à la seconde utilisation', async () => {
  await logout(page);
  await passwordStep(page);
  await page.getByRole('button', { name: 'Utiliser un code de secours' }).click();
  await page.getByRole('textbox', { name: 'Code de secours' }).fill(codes[0]!.toLowerCase());
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: 'Dossiers', level: 1 })).toBeVisible();
  // Le Centre de sécurité n'est plus la page d'arrivée : on y accède explicitement.
  await page.goto('/securite');
  await expect(page.getByRole('heading', { name: 'Centre de sécurité' })).toBeVisible();
  await expect(page.getByText('9 sur 10 restants')).toBeVisible();

  await logout(page);
  await passwordStep(page);
  await page.getByRole('button', { name: 'Utiliser un code de secours' }).click();
  await page.getByRole('textbox', { name: 'Code de secours' }).fill(codes[0]!);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('alert')).toContainText('invalides');
  await loginWithTotpFromRecovery();
});

async function loginWithTotpFromRecovery() {
  await page.getByRole('button', { name: 'Retour au code TOTP' }).click();
  await page.getByLabel('Code TOTP à 6 chiffres').fill(await freshTotp(request, secret));
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: 'Dossiers', level: 1 })).toBeVisible();
  // Le Centre de sécurité n'est plus la page d'arrivée : on y accède explicitement.
  await page.goto('/securite');
  await expect(page.getByRole('heading', { name: 'Centre de sécurité' })).toBeVisible();
}

test('accès direct à l’API sans session : refus par défaut sur toutes les routes protégées', async () => {
  const anonymous = await (await import('@playwright/test')).request.newContext();
  const reads = [
    '/api/v1/auth/sessions',
    '/api/v1/auth/passkeys',
    '/api/v1/auth/recovery-codes',
    '/api/v1/auth/login-history',
    '/api/v1/security/lockdown',
    '/api/v1/setup/progress',
  ];
  for (const path of reads) {
    expect((await anonymous.get(BACKEND + path)).status(), path).toBe(401);
  }
  const writes: [string, string][] = [
    ['POST', '/api/v1/auth/step-up'],
    ['POST', '/api/v1/auth/sessions/revoke-all'],
    ['POST', '/api/v1/auth/recovery-codes/regenerate'],
    ['POST', '/api/v1/security/lockdown'],
    ['DELETE', '/api/v1/security/lockdown'],
    ['POST', '/api/v1/setup/complete'],
  ];
  for (const [method, path] of writes) {
    const res = await anonymous.fetch(BACKEND + path, { method, data: { code: '123456' } });
    expect(res.status(), `${method} ${path}`).toBe(401);
  }
  // Origine étrangère refusée même pour la connexion.
  const evil = await anonymous.post(`${BACKEND}/api/v1/auth/login`, {
    data: { email: OWNER.email, password: OWNER.password },
    headers: { origin: 'https://evil.test' },
  });
  expect(evil.status()).toBe(403);
  await anonymous.dispose();
});

test('sessions : une autre session apparaît, se révoque après réauthentification et est coupée', async ({
  browser,
}) => {
  const other = await browser.newContext({ baseURL: 'http://localhost:4300' });
  const otherPage = await other.newPage();
  await loginWithTotpOn(otherPage);

  await page.reload();
  const table = page.getByRole('table', { name: 'Sessions administrateur ouvertes' });
  await expect(table.getByRole('row')).toHaveCount(3); // en-tête + 2 sessions
  await expect(table.getByText('Session actuelle')).toBeVisible();

  // Fenêtre de réauthentification écoulée (10 min) : le serveur exige un nouveau code.
  await advance(request, 11 * 60_000);
  await table.getByRole('button', { name: 'Révoquer' }).click();
  await answerReauth(page);
  await expect(page.getByText('Session révoquée.')).toBeVisible();
  await expect(table.getByRole('row')).toHaveCount(2);

  // La session révoquée perd l'accès côté serveur immédiatement.
  await otherPage.reload();
  await expect(otherPage).toHaveURL(/\/connexion$/);
  await other.close();
});

async function loginWithTotpOn(p: Page) {
  await passwordStep(p);
  await p.getByLabel('Code TOTP à 6 chiffres').fill(await freshTotp(request, secret));
  await p.getByRole('button', { name: 'Se connecter' }).click();
  await expect(p.getByRole('heading', { name: 'Dossiers', level: 1 })).toBeVisible();
  // Le Centre de sécurité n'est plus la page d'arrivée : on y accède explicitement.
  await p.goto('/securite');
  await expect(p.getByRole('heading', { name: 'Centre de sécurité' })).toBeVisible();
}

test('Passkeys : ajout d’une seconde, suppression ; la dernière reste protégée', async () => {
  await page.reload();
  const table = page.getByRole('table', { name: 'Passkeys enregistrées' });
  await expect(table.getByRole('row')).toHaveCount(2);
  // Une seule Passkey : suppression désactivée.
  await expect(table.getByRole('button', { name: /Supprimer/ })).toBeDisabled();

  // Le même authentificateur ne peut pas être enregistré deux fois (exclusion des identifiants existants).
  await page.getByRole('button', { name: 'Ajouter une Passkey' }).click();
  await expect(page.getByRole('alert')).toContainText('déjà enregistré');
  // Un second authentificateur remplace le premier (un seul à la fois pour lever toute ambiguïté).
  await authenticator.cdp.send('WebAuthn.removeVirtualAuthenticator', {
    authenticatorId: authenticator.id,
  });
  authenticator = await addAuthenticator(context, page);
  await page.getByLabel('Nom de la nouvelle Passkey (facultatif)').fill('Clé de secours');
  await page.getByRole('button', { name: 'Ajouter une Passkey' }).click();
  await expect(page.getByText('Passkey enregistrée.')).toBeVisible(); // réauth encore récente
  await expect(table.getByRole('row')).toHaveCount(3);
  expect(await credentialCount(authenticator)).toBe(1);

  await table
    .getByRole('row', { name: /Clé de secours/ })
    .getByRole('button')
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Supprimer' }).click();
  await expect(page.getByText('Passkey supprimée.')).toBeVisible();
  await expect(table.getByRole('row')).toHaveCount(2);
});

test('codes de secours : régénération après réauthentification, anciens codes invalidés', async () => {
  await advance(request, 11 * 60_000);
  await page.getByRole('button', { name: 'Régénérer les codes' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Régénérer' }).click();
  await answerReauth(page);
  const items = page.getByRole('list', { name: 'Nouveaux codes de secours' }).getByRole('listitem');
  await expect(items).toHaveCount(10);
  const fresh = (await items.allTextContents()).map((t) => t.trim());
  expect(fresh.some((c) => codes.includes(c))).toBe(false);
  await page.getByRole('button', { name: 'Masquer les codes' }).click();
  await expect(items).toHaveCount(0);
  await expect(page.getByText('10 sur 10 restants')).toBeVisible();

  // Un ancien code ne permet plus de se connecter.
  await logout(page);
  await passwordStep(page);
  await page.getByRole('button', { name: 'Utiliser un code de secours' }).click();
  await page.getByRole('textbox', { name: 'Code de secours' }).fill(codes[1]!);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('alert')).toContainText('invalides');
  await page.getByRole('textbox', { name: 'Code de secours' }).fill(fresh[0]!);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: 'Dossiers', level: 1 })).toBeVisible();
  // Le Centre de sécurité n'est plus la page d'arrivée : on y accède explicitement.
  await page.goto('/securite');
  await expect(page.getByRole('heading', { name: 'Centre de sécurité' })).toBeVisible();
});

test('verrouillage d’urgence : coupe les autres sessions, conserve la courante, se lève', async ({
  browser,
}) => {
  const other = await browser.newContext({ baseURL: 'http://localhost:4300' });
  const otherPage = await other.newPage();
  await loginWithTotpOn(otherPage);

  await page.getByRole('button', { name: 'Verrouiller en urgence' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Verrouiller' }).click();
  await expect(page.getByText('Verrouillage actif')).toBeVisible();
  await otherPage.reload();
  await expect(otherPage).toHaveURL(/\/connexion$/);
  await other.close();

  await page.getByRole('button', { name: 'Lever le verrouillage' }).click();
  await expect(page.getByText('Verrouillage levé.')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
});

test('thème sombre : écrans d’authentification accessibles', async () => {
  await page.addInitScript(() => localStorage.setItem('relais.theme', 'dark'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await axeViolations(page)).toEqual([]);
  await logout(page);
  expect(await axeViolations(page)).toEqual([]);
});

test('l’ensemble du parcours de connexion se fait au clavier', async () => {
  await page.goto('/connexion');
  await page.getByLabel('Adresse e-mail').focus();
  await page.keyboard.type(OWNER.email);
  await page.keyboard.press('Tab');
  await page.keyboard.type(OWNER.password);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Second facteur' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.type(await freshTotp(request, secret));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Dossiers', level: 1 })).toBeVisible();
  // Le Centre de sécurité n'est plus la page d'arrivée : on y accède explicitement.
  await page.goto('/securite');
  await expect(page.getByRole('heading', { name: 'Centre de sécurité' })).toBeVisible();
});

// Concurrence : deux navigateurs lancent l'installation en même temps ; un seul propriétaire subsiste.
test('installations concurrentes : un seul propriétaire, l’assistant perdant est refusé puis fermé', async ({
  browser,
}) => {
  await resetBackend(request);
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  for (let i = 0; i < 2; i++) {
    const ctx = await browser.newContext({ baseURL: 'http://localhost:4300' });
    const p = await ctx.newPage();
    await addAuthenticator(ctx, p);
    await p.goto('/installation');
    await fillSetupAccount(p);
    contexts.push(ctx);
    pages.push(p);
  }
  await Promise.all(pages.map((p) => p.getByRole('button', { name: 'Continuer' }).click()));
  for (const p of pages) {
    await expect(p.getByRole('heading', { name: 'Application d’authentification' })).toBeVisible();
  }
  expect((await state(request)).owners).toBe(1); // jamais deux propriétaires

  // Le dernier démarrage a remplacé le premier : une seule session de setup reste valable.
  const winners: Page[] = [];
  for (const p of pages) {
    const key = (await p.getByTestId('totp-secret').textContent())!.trim();
    await p.getByLabel('Code TOTP à 6 chiffres').fill(await freshTotp(request, key));
    await p.getByRole('button', { name: 'Valider le code' }).click();
    const next = p.getByRole('heading', { name: 'Enregistrer une Passkey' });
    await expect(next.or(p.getByRole('alert'))).toBeVisible();
    if (await next.isVisible()) winners.push(p);
  }
  expect(winners).toHaveLength(1);
  const winner = winners[0]!;
  const loser = pages.find((p) => p !== winner)!;
  await expect(loser.getByRole('alert')).toContainText('Authentification requise');

  await winner.getByRole('button', { name: 'Enregistrer une Passkey' }).click();
  await winner.getByRole('button', { name: 'Continuer' }).click();
  await winner.getByRole('button', { name: 'Générer les codes' }).click();
  await winner.getByLabel('J’ai conservé ces codes en lieu sûr.').check();
  await winner.getByRole('button', { name: 'Terminer l’installation' }).click();
  await expect(winner).toHaveURL(/\/dossiers$/);
  expect(await state(request)).toMatchObject({ owners: 1, completeOwners: 1 });

  // L'assistant perdant ne peut plus rien faire : l'installation est close.
  await loser.goto('/installation');
  await expect(loser).toHaveURL(/\/connexion$/);
  await Promise.all(contexts.map((c) => c.close()));
});
