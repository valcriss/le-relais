import { createHmac } from 'node:crypto';
import type { APIRequestContext, BrowserContext, CDPSession, Page } from '@playwright/test';

export const BACKEND = 'http://127.0.0.1:3100';
export const MAILPIT = process.env['MAILPIT_API_URL'] ?? 'http://127.0.0.1:58025';
export const SETUP_TOKEN = 'jeton-installation-e2e-synthetique';
export const OWNER = {
  firstName: 'Camille',
  lastName: 'Exemple',
  email: 'proprietaire@exemple.test',
  password: 'une phrase de passe e2e solide',
};

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(s: string): Buffer {
  let bits = '';
  for (const c of s.replace(/=+$/, '').toUpperCase())
    bits += B32.indexOf(c).toString(2).padStart(5, '0');
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** RFC 6238 (SHA-1, 6 chiffres, 30 s) : code pour l'instant donné. */
export function totpAt(secret: string, timeMs: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(timeMs / 30_000)));
  const h = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  const n = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(n % 1_000_000).padStart(6, '0');
}

export async function resetBackend(request: APIRequestContext): Promise<void> {
  await request.post(`${BACKEND}/__e2e/reset`, { data: {} });
  await request.delete(`${MAILPIT}/api/v1/messages`);
}

export async function advance(request: APIRequestContext, ms: number): Promise<void> {
  await request.post(`${BACKEND}/__e2e/advance`, { data: { ms } });
}

/**
 * Code TOTP valide, jamais déjà consommé : l'horloge du serveur de test avance d'un pas (30 s) à chaque
 * appel, car chaque pas n'est utilisable qu'une fois (protection de rejeu).
 */
export async function freshTotp(request: APIRequestContext, secret: string): Promise<string> {
  await advance(request, 30_000);
  const { now } = (await (await request.get(`${BACKEND}/__e2e/time`)).json()) as { now: number };
  return totpAt(secret, now);
}

export async function state(request: APIRequestContext) {
  return (await (await request.get(`${BACKEND}/__e2e/state`)).json()) as {
    owners: number;
    completeOwners: number;
    passkeys: number;
    recoveryCodes: number;
    audit: string[];
  };
}

export interface VirtualAuthenticator {
  cdp: CDPSession;
  id: string;
}

/** Authentificateur WebAuthn virtuel (CDP) : plateforme, résidente, vérification utilisateur réussie. */
export async function addAuthenticator(
  context: BrowserContext,
  page: Page,
): Promise<VirtualAuthenticator> {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { cdp, id: authenticatorId };
}

export async function credentialCount(a: VirtualAuthenticator): Promise<number> {
  const { credentials } = await a.cdp.send('WebAuthn.getCredentials', { authenticatorId: a.id });
  return credentials.length;
}

export async function mails(request: APIRequestContext) {
  const res = await request.get(`${MAILPIT}/api/v1/messages`);
  return ((await res.json()) as { messages: { Subject: string; To: { Address: string }[] }[] })
    .messages;
}

export async function fillSetupAccount(
  page: Page,
  overrides: Partial<typeof OWNER & { token: string }> = {},
) {
  const o = { ...OWNER, token: SETUP_TOKEN, ...overrides };
  await page.getByLabel('Jeton d’installation').fill(o.token);
  await page.getByLabel('Prénom').fill(o.firstName);
  await page.getByLabel('Nom', { exact: true }).fill(o.lastName);
  await page.getByLabel('Adresse e-mail').fill(o.email);
  await page.getByLabel('Mot de passe', { exact: true }).fill(o.password);
  await page.getByLabel('Confirmation du mot de passe').fill(o.password);
}
