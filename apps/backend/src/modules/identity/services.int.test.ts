import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FakeClock,
  RecordingMailer,
  SETUP_TOKEN,
  db,
  fastHasher,
  keyring,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';
import { AuditService } from './application/audit.service.js';
import { AuthService } from './application/auth.service.js';
import { LoginHistoryService } from './application/login-history.service.js';
import { PasskeyService } from './application/passkey.service.js';
import { RecoveryCodeService } from './application/recovery-code.service.js';
import { SessionService } from './application/session.service.js';
import { SetupService } from './application/setup.service.js';
import { WebAuthn } from './infrastructure/webauthn.js';

const clock = new FakeClock();
const sessions = new SessionService(db, keyring, clock);
const audit = new AuditService(db, clock);
const webauthn = new WebAuthn({ rpId: 'localhost', rpName: 't', origin: 'http://localhost:4200' });
const passkeys = new PasskeyService(db, webauthn, sessions, audit, clock);
const recovery = new RecoveryCodeService(db, keyring, audit);
const history = new LoginHistoryService(db, clock, new RecordingMailer(), audit);
const auth = new AuthService(db, keyring, clock, fastHasher, sessions, audit, passkeys, history);
const setup = new SetupService(
  db,
  keyring,
  clock,
  fastHasher,
  sessions,
  audit,
  SETUP_TOKEN,
  passkeys,
  recovery,
  history,
  auth,
);

beforeEach(async () => {
  await resetDb();
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

describe('défis WebAuthn', () => {
  it('un défi lu simultanément ne peut être consommé qu’une fois', async () => {
    const { id } = await seedOwner();
    const s = await sessions.issue(id, 'mfa_pending');
    await sessions.setChallenge(s.id, 'login', 'c1');
    expect(await sessions.takeChallenge(s.id, 'register')).toBeNull(); // autre usage
    expect(await sessions.takeChallenge(s.id, 'login')).toBe('c1'); // consommé
    // Lecture obsolète : le défi a déjà été consommé entre la lecture et la mise à jour.
    const spy = vi
      .spyOn(db.session, 'findUniqueOrThrow')
      .mockResolvedValueOnce({ webauthnChallenge: 'login:c1' } as never);
    expect(await sessions.takeChallenge(s.id, 'login')).toBeNull();
    spy.mockRestore();
    expect(await sessions.takeChallenge(s.id, 'login')).toBeNull(); // défi vide en base
  });

  it('une assertion dont l’identifiant n’est pas une chaîne ou d’un autre propriétaire est refusée', async () => {
    const { id } = await seedOwner();
    const s = await sessions.issue(id, 'mfa_pending');
    const active = {
      id: s.id,
      ownerId: id,
      stage: 'mfa_pending' as const,
      csrfHash: '',
      reauthAt: null,
    };
    await sessions.setChallenge(s.id, 'login', 'c');
    expect(await passkeys.verifyAuthentication(active, { id: 42 })).toBe(false);
    await db.passkey.create({
      data: {
        ownerId: id,
        credentialId: 'abc',
        publicKey: Buffer.alloc(4),
        transports: [],
        name: 'x',
        deviceType: 'singleDevice',
        backedUp: false,
      },
    });
    await sessions.setChallenge(s.id, 'login', 'c');
    expect(
      await passkeys.verifyAuthentication({ ...active, ownerId: 'autre' }, { id: 'abc' }),
    ).toBe(false);
  });
});

describe('historique : contexte minimal', () => {
  it('enregistre et notifie sans adresse IP ni navigateur connus', async () => {
    const { id } = await seedOwner();
    const mailer = new RecordingMailer();
    const h = new LoginHistoryService(db, clock, mailer, audit);
    await h.record(id, 'success', 'totp', { correlationId: 'corr-1234' });
    await h.notifyNewLogin(id, 'inconnue', { correlationId: 'corr-1234' });
    const [row] = await h.list(id);
    expect(row).toMatchObject({ ip: null, userAgent: null });
    expect(mailer.sent[0]?.text).toContain('Adresse IP : inconnue');
    expect(mailer.sent[0]?.text).toContain('Navigateur : inconnu');
    expect(mailer.sent[0]?.text).toContain('Méthode : inconnue');
  });
});

describe('setup : courses de concurrence', () => {
  it('une session de setup ne peut plus agir si le setup vient d’être clos', async () => {
    const { id } = await seedOwner(); // propriétaire déjà opérationnel
    const s = await sessions.issue(id, 'setup');
    const active = { id: s.id, ownerId: id, stage: 'setup' as const, csrfHash: '', reauthAt: null };
    await expect(setup.progress(active)).rejects.toMatchObject({ status: 404 });
  });

  it('génération de codes : le setup est clos entre la vérification et la transaction', async () => {
    const { id } = await seedOwner();
    await db.owner.update({ where: { id }, data: { setupComplete: false } });
    const s = await sessions.issue(id, 'setup');
    const active = { id: s.id, ownerId: id, stage: 'setup' as const, csrfHash: '', reauthAt: null };
    vi.spyOn(passkeys, 'count').mockImplementation(async () => {
      await db.owner.update({ where: { id }, data: { setupComplete: true } });
      return 1;
    });
    await expect(
      setup.generateRecoveryCodes(active, { correlationId: 'corr-1234' }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('finalisation : le setup est clos entre la lecture et le verrou', async () => {
    const { id } = await seedOwner();
    const s = await sessions.issue(id, 'setup');
    const active = { id: s.id, ownerId: id, stage: 'setup' as const, csrfHash: '', reauthAt: null };
    await expect(setup.complete(active, { correlationId: 'corr-1234' })).rejects.toMatchObject({
      status: 404,
    });
  });
});
