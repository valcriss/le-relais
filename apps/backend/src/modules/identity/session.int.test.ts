import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FakeClock,
  SETUP_TOKEN,
  db,
  fastHasher,
  keyring,
  resetDb,
  seedOwner,
} from '../../../test/helpers.js';
import { AuditService } from './application/audit.service.js';
import { AuthService } from './application/auth.service.js';
import { SessionService } from './application/session.service.js';
import { SetupService } from './application/setup.service.js';

const clock = new FakeClock();
const sessions = new SessionService(db, keyring, clock);
const audit = new AuditService(db, clock);
const auth = new AuthService(db, keyring, clock, fastHasher, sessions, audit);
const setup = new SetupService(db, keyring, clock, fastHasher, sessions, audit, SETUP_TOKEN, auth);

beforeEach(resetDb);
afterAll(() => db.$disconnect());

describe('SessionService', () => {
  it('émet une session sans user-agent et ne conserve que les empreintes des jetons', async () => {
    const { id } = await seedOwner();
    const s = await sessions.issue(id, 'full');
    const row = await db.session.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.userAgent).toBeNull();
    expect(row.tokenHash).not.toContain(s.token);
    expect(row.csrfHash).not.toContain(s.csrfToken);
  });

  it('tronque un user-agent démesuré', async () => {
    const { id } = await seedOwner();
    const s = await sessions.issue(id, 'full', 'x'.repeat(500));
    expect((await db.session.findUniqueOrThrow({ where: { id: s.id } })).userAgent).toHaveLength(
      200,
    );
  });

  it('révoque toutes les sessions sauf la courante', async () => {
    const { id } = await seedOwner();
    const a = await sessions.issue(id, 'full');
    await sessions.issue(id, 'full');
    expect(await sessions.revokeAllExcept(id, a.id)).toBe(1);
  });
});

describe('SetupService', () => {
  it('refuse la validation TOTP une fois le setup terminé', async () => {
    const { id } = await seedOwner();
    const s = await sessions.issue(id, 'setup');
    const active = await sessions.authenticate(s.token);
    await expect(
      setup.confirmTotp(active!, '123456', { correlationId: 'test-1234' }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('reste fermé même si le setup se termine pendant le démarrage (course)', async () => {
    await seedOwner();
    // Première lecture (hors verrou) : « ouvert » ; la lecture sous verrou voit la réalité.
    vi.spyOn(db.owner, 'count').mockResolvedValueOnce(0);
    await expect(
      setup.start(
        {
          setupToken: SETUP_TOKEN,
          firstName: 'A',
          lastName: 'B',
          email: 'autre@exemple.test',
          password: 'un mot de passe suffisamment long',
          passwordConfirmation: 'un mot de passe suffisamment long',
        },
        { correlationId: 'test-1234' },
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(await db.owner.count()).toBe(1);
    vi.restoreAllMocks();
  });
});
