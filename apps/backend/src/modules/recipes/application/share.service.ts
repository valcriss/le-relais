import type { ShareCreated, ShareView, SharePublicInfo } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { type Keyring, randomToken } from '../../../shared/keyring.js';
import { conflict, notFound } from '../../../shared/errors.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import type { ArchiveService, OpenedArchive } from './archive.service.js';
import type { Actor } from './recipe.service.js';

const PURPOSE = 'share-link';

/**
 * Partage temporaire d'une archive : lien secret à durée et nombre de téléchargements bornés, révocable. Seule
 * l'empreinte du jeton est conservée. Toute anomalie (jeton inconnu, expiré, révoqué, épuisé, console verrouillée)
 * répond de façon indistincte (404) : aucune information n'est donnée à qui devine un lien.
 */
export class ShareService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly keyring: Keyring,
    private readonly archives: ArchiveService,
    private readonly audit: AuditService,
    private readonly publicOrigin: string,
    private readonly lockedDown: () => Promise<boolean>,
  ) {}

  private view(s: {
    id: string;
    archiveId: string;
    createdAt: Date;
    expiresAt: Date;
    revokedAt: Date | null;
    downloads: number;
    maxDownloads: number;
  }): ShareView {
    return {
      id: s.id,
      archiveId: s.archiveId,
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      revokedAt: s.revokedAt?.toISOString() ?? null,
      downloads: s.downloads,
      maxDownloads: s.maxDownloads,
    };
  }

  async list(archiveId: string): Promise<ShareView[]> {
    if (!(await this.db.archive.findUnique({ where: { id: archiveId } }))) throw notFound();
    const rows = await this.db.shareLink.findMany({
      where: { archiveId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map((r) => this.view(r));
  }

  async create(
    archiveId: string,
    input: { ttlHours: number; maxDownloads: number },
    a: Actor,
  ): Promise<ShareCreated> {
    const arch = await this.archives.get(archiveId);
    if (!arch.sharingAllowed) {
      throw conflict('sharing_disabled', 'Le partage n’est pas autorisé pour cette recette.');
    }
    if (!arch.copies.some((c) => c.status === 'OK')) {
      throw conflict('no_valid_copy', 'Aucune copie valide de cette archive.');
    }
    const token = randomToken(32);
    const now = this.clock.now();
    const row = await this.db.shareLink.create({
      data: {
        archiveId,
        tokenHash: this.keyring.hash(PURPOSE, token),
        expiresAt: new Date(now.getTime() + input.ttlHours * 3_600_000),
        maxDownloads: input.maxDownloads,
      },
    });
    await this.audit.record({
      actor: a.ownerId,
      type: 'share.created',
      result: 'success',
      correlationId: a.correlationId,
      resource: `share:${row.id}`,
      metadata: { archive: archiveId, ttlHours: input.ttlHours, maxDownloads: input.maxDownloads },
    });
    return { ...this.view(row), url: `${this.publicOrigin}/api/v1/share/${token}/download` };
  }

  async revoke(id: string, a: Actor): Promise<void> {
    const res = await this.db.shareLink.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
    if (res.count !== 1) throw notFound();
    await this.audit.record({
      actor: a.ownerId,
      type: 'share.revoked',
      result: 'success',
      correlationId: a.correlationId,
      resource: `share:${id}`,
    });
  }

  private async lookup(token: string) {
    if (await this.lockedDown()) throw notFound();
    const s = await this.db.shareLink.findUnique({
      where: { tokenHash: this.keyring.hash(PURPOSE, token) },
    });
    if (!s || s.revokedAt || s.expiresAt <= this.clock.now() || s.downloads >= s.maxDownloads) {
      throw notFound();
    }
    return s;
  }

  async info(token: string): Promise<SharePublicInfo> {
    const s = await this.lookup(token);
    const a = await this.archives.get(s.archiveId);
    return {
      name: a.name,
      bytes: a.bytes,
      sha256: a.sha256,
      encrypted: a.encrypted,
      expiresAt: s.expiresAt.toISOString(),
    };
  }

  /** Téléchargement public : le compteur est consommé au début d'un téléchargement (pas à chaque reprise partielle). */
  async download(
    token: string,
    range: string | undefined,
    correlationId: string,
    signal?: AbortSignal,
  ): Promise<OpenedArchive> {
    const s = await this.lookup(token);
    const resumed = range !== undefined && !/^bytes=0-/.test(range.trim());
    if (!resumed) {
      const claimed = await this.db.shareLink.updateMany({
        where: {
          id: s.id,
          revokedAt: null,
          expiresAt: { gt: this.clock.now() },
          downloads: { lt: s.maxDownloads },
        },
        data: { downloads: { increment: 1 } },
      });
      if (claimed.count !== 1) throw notFound();
    }
    try {
      return await this.archives.open(
        s.archiveId,
        { range, signal },
        { ownerId: `share:${s.id}`, correlationId },
        'share.downloaded',
      );
    } catch (e) {
      // Téléchargement non servi (agent indisponible…) : il ne consomme pas le quota du lien.
      if (!resumed) {
        await this.db.shareLink.update({
          where: { id: s.id },
          data: { downloads: { decrement: 1 } },
        });
      }
      throw e;
    }
  }
}
