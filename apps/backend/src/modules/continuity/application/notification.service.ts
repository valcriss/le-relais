import { randomInt, timingSafeEqual, randomUUID } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { AppError, conflict, notFound, validation } from '../../../shared/errors.js';
import type { Keyring } from '../../../shared/keyring.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import { normalizeEmail } from '../domain/recipients.js';
import { TEMPLATE_KEYS, type NotificationKey, renderTemplate } from '../domain/templates.js';
import type { Courier } from '../infrastructure/courier.js';
import type { Actor } from './continuity.service.js';
import { enqueue } from './delivery.service.js';
import type { RealRecipients } from './ports.js';
import type { TemplateService } from './templates.service.js';

const CODE_TTL_MS = 15 * 60_000;
const MAX_CODE_ATTEMPTS = 5;
const MAX_TEST_ADDRESSES = 10;
export const TEST_RESULTS = ['inbox', 'spam', 'missing'] as const;
export type TestResult = (typeof TEST_RESULTS)[number];
export type TxtResolver = (name: string) => Promise<string[][]>;

export interface TestAddressView {
  id: string;
  email: string;
  verified: boolean;
}

export interface DeliveryView {
  id: string;
  template: string;
  recipient: string;
  status: string;
  attempts: number;
  error: string | null;
  createdAt: string;
  acceptedAt: string | null;
  isTest: boolean;
  testResult: string | null;
}

export interface Diagnostics {
  mailEnabled: boolean;
  smtp: { host: string; port: string; secure: boolean } | null;
  fromDomain: string | null;
  spf: { found: boolean; record: string | null } | null;
  dmarc: { found: boolean; record: string | null } | null;
  dkim: string;
  notice: string;
}

const NOTICE =
  'SMTP accepté ne prouve pas la réception. DNS seul ne suffit pas : vérifiez la signature DKIM et l’alignement sur un message réellement reçu. Aucun diagnostic ne garantit la délivrabilité.';

/** Adresses de test vérifiées, tests de délivrabilité, historique et diagnostic (docs/05). */
export class NotificationService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly keyring: Keyring,
    private readonly courier: Courier,
    private readonly templates: TemplateService,
    private readonly recipients: RealRecipients,
    private readonly audit: AuditService,
    private readonly smtpUrl: string | undefined,
    private readonly mailFrom: string,
    private readonly resolve: TxtResolver = resolveTxt,
  ) {}

  // --- Adresses de test ---
  async listTestAddresses(): Promise<TestAddressView[]> {
    const rows = await this.db.testAddress.findMany({ orderBy: { createdAt: 'asc' } });
    return rows.map((a) => ({ id: a.id, email: a.email, verified: a.verifiedAt !== null }));
  }

  private codeHash(id: string, code: string): string {
    return this.keyring.hash('test-address-code', `${id}:${code}`);
  }

  /** Ajoute une adresse de test (distincte de TOUT destinataire réel) et envoie un code de vérification. */
  async addTestAddress(emailRaw: string, actor: Actor): Promise<TestAddressView> {
    const email = normalizeEmail(emailRaw);
    if (!this.courier.enabled)
      throw conflict('mail_disabled', 'Aucun transport e-mail n’est configuré.');
    if ((await this.recipients.all()).has(email))
      throw conflict(
        'real_recipient',
        'Cette adresse est celle d’un destinataire réel : choisissez une adresse de test distincte.',
      );
    if ((await this.db.testAddress.count()) >= MAX_TEST_ADDRESSES)
      throw conflict('too_many_test_addresses', 'Trop d’adresses de test.');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const existing = await this.db.testAddress.findUnique({ where: { email } });
    if (existing?.verifiedAt)
      throw conflict('already_verified', 'Cette adresse est déjà vérifiée.');
    const row = existing ?? (await this.db.testAddress.create({ data: { email } }));
    await this.db.testAddress.update({
      where: { id: row.id },
      data: {
        codeHash: this.codeHash(row.id, code),
        codeExpires: new Date(this.clock.now().getTime() + CODE_TTL_MS),
        attempts: 0,
      },
    });
    const owner = await this.db.owner.findFirstOrThrow({ where: { setupComplete: true } });
    const t = await this.templates.get('test_address_verify');
    const body = renderTemplate(t, {
      'owner.firstName': owner.firstName,
      'verification.code': code,
    });
    try {
      await this.courier.deliver({ to: email, ...body });
    } catch {
      throw new AppError(502, 'mail_failed', 'L’envoi du code de vérification a échoué.');
    }
    await this.audit.record({
      actor: actor.ownerId,
      type: 'notification.test_address_added',
      result: 'success',
      correlationId: actor.correlationId,
      resource: row.id,
    });
    return { id: row.id, email, verified: false };
  }

  async verifyTestAddress(id: string, code: string, actor: Actor): Promise<TestAddressView> {
    const row = await this.db.testAddress.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.verifiedAt) return { id, email: row.email, verified: true };
    const now = this.clock.now();
    if (
      !row.codeHash ||
      !row.codeExpires ||
      row.codeExpires < now ||
      row.attempts >= MAX_CODE_ATTEMPTS
    )
      throw conflict('code_expired', 'Code expiré ou trop d’essais : demandez un nouveau code.');
    const given = Buffer.from(this.codeHash(id, code));
    const expected = Buffer.from(row.codeHash);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      await this.db.testAddress.update({ where: { id }, data: { attempts: { increment: 1 } } });
      throw validation('Code invalide.');
    }
    await this.db.testAddress.update({
      where: { id },
      data: { verifiedAt: now, codeHash: null, codeExpires: null, attempts: 0 },
    });
    await this.audit.record({
      actor: actor.ownerId,
      type: 'notification.test_address_verified',
      result: 'success',
      correlationId: actor.correlationId,
      resource: id,
    });
    return { id, email: row.email, verified: true };
  }

  async removeTestAddress(id: string): Promise<void> {
    const res = await this.db.testAddress.deleteMany({ where: { id } });
    if (res.count === 0) throw notFound();
  }

  // --- Tests de délivrabilité ---
  /** Envoie un modèle (ou tous) vers les adresses de test vérifiées, avec des données fictives et sans préfixe. */
  async runTests(template: NotificationKey | 'all', actor: Actor): Promise<{ enqueued: number }> {
    const keys: NotificationKey[] =
      template === 'all' ? TEMPLATE_KEYS.filter((k) => k !== 'test_address_verify') : [template];
    if (template !== 'all' && !(TEMPLATE_KEYS as readonly string[]).includes(template))
      throw notFound();
    if (template === 'test_address_verify') throw validation('Ce modèle n’est pas testable ici.');
    const addresses = await this.db.testAddress.findMany({ where: { verifiedAt: { not: null } } });
    if (addresses.length === 0)
      throw conflict('no_test_address', 'Aucune adresse de test vérifiée : le test est bloqué.');
    const batch = randomUUID();
    const enqueued = await enqueue(
      this.db,
      addresses.flatMap((a) =>
        keys.map((k) => ({
          idempotencyKey: `test:manual:${batch}:${a.id}:${k}`,
          templateKey: k,
          recipient: a.email,
          isTest: true,
          nextAttemptAt: this.clock.now(),
        })),
      ),
    );
    await this.audit.record({
      actor: actor.ownerId,
      type: 'notification.test_started',
      result: 'success',
      correlationId: actor.correlationId,
      metadata: { template, enqueued },
    });
    return { enqueued };
  }

  /** Résultat constaté à la main par le propriétaire (boîte principale, indésirables, non reçu). */
  async recordTestResult(id: string, result: TestResult): Promise<void> {
    const res = await this.db.outbox.updateMany({
      where: { id, isTest: true, status: 'ACCEPTED' },
      data: { testResult: result, testResultAt: this.clock.now() },
    });
    if (res.count === 0) throw notFound();
    await this.db.continuitySettings.updateMany({
      where: { id: 1 },
      data: { lastSpamCheckAt: this.clock.now() },
    });
  }

  // --- Historique ---
  /** Historique des envois RÉELS et des tests ; les simulations ont leur propre historique. */
  async history(scope: 'real' | 'test', limit: number): Promise<DeliveryView[]> {
    const rows = await this.db.outbox.findMany({
      where: { simulationId: null, isTest: scope === 'test' },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      template: r.templateKey,
      recipient: r.recipient,
      status: r.status,
      attempts: r.attempts,
      error: r.lastError,
      createdAt: r.createdAt.toISOString(),
      acceptedAt: r.acceptedAt?.toISOString() ?? null,
      isTest: r.isTest,
      testResult: r.testResult,
    }));
  }

  /** Relance manuelle d'un envoi abandonné (incident). */
  async retry(id: string): Promise<void> {
    const res = await this.db.outbox.updateMany({
      where: { id, status: 'DEAD', simulationId: null },
      data: { status: 'PENDING', attempts: 0, nextAttemptAt: this.clock.now(), lastError: null },
    });
    if (res.count === 0) throw notFound();
  }

  // --- Diagnostic ---
  async diagnostics(): Promise<Diagnostics> {
    const domain = this.mailFrom.match(/@([^>\s]+)>?\s*$/)?.[1]?.toLowerCase() ?? null;
    let smtp: Diagnostics['smtp'] = null;
    if (this.smtpUrl) {
      const u = new URL(this.smtpUrl);
      smtp = { host: u.hostname, port: u.port, secure: u.protocol === 'smtps:' };
    }
    const txt = async (name: string, prefix: string) => {
      try {
        const records = (await this.resolve(name)).map((r) => r.join(''));
        const record = records.find((r) => r.toLowerCase().startsWith(prefix)) ?? null;
        return { found: record !== null, record };
      } catch {
        return { found: false, record: null };
      }
    };
    return {
      mailEnabled: this.courier.enabled,
      smtp,
      fromDomain: domain,
      spf: domain ? await txt(domain, 'v=spf1') : null,
      dmarc: domain ? await txt(`_dmarc.${domain}`, 'v=dmarc1') : null,
      dkim: 'Non vérifiable par DNS sans le sélecteur : contrôlez la signature sur un message reçu.',
      notice: NOTICE,
    };
  }
}
