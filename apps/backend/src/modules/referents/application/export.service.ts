import type { FolderSummary } from '@relais/contracts';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import { AppError, notFound } from '../../../shared/errors.js';
import type { AccessService } from '../../folders/application/access.service.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import { type ZipEntry, buildZip, safeName } from '../domain/zip.js';
import { type RefSession, type ReferentAccess, auditActor } from './access.service.js';
import type { SpaceService } from './space.service.js';

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (title: string, body: string): string =>
  `<!doctype html><html lang="fr"><head><meta charset="utf-8">` +
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
  `<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:48rem;margin:2rem auto;padding:0 1rem}` +
  `pre{white-space:pre-wrap;background:#f4f4f4;padding:.75rem}</style></head><body>${body}</body></html>`;

async function drain(stream: AsyncIterable<Buffer | Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

/**
 * Export documentaire autonome : ZIP (HTML navigable hors ligne + instructions + documents autorisés).
 * Exige un code à usage unique ; ne contient jamais de lien, de jeton ni de dossier hors droits. Le PDF n'est pas
 * produit (aucune dépendance ajoutée) : à décider.
 */
export class ExportService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly access: AccessService,
    private readonly referentAccess: ReferentAccess,
    private readonly space: SpaceService,
    private readonly audit: AuditService,
    private readonly maxBytes: number,
  ) {}

  async build(s: RefSession, folderId: string | null, correlationId: string): Promise<Buffer> {
    // Autorisations d'abord : aucune lecture avant le code ni avant la vérification des droits.
    if (folderId) await this.access.assertRead(this.space.subject(s), folderId);
    await this.referentAccess.consumeGrant(s, 'export');
    const all = await this.space.listFolders(s);
    const scope = folderId ? this.within(all, folderId) : all;
    if (scope.length === 0) throw notFound();
    const owner = await this.db.owner.findFirstOrThrow({ where: { setupComplete: true } });
    const entries: ZipEntry[] = [];
    let total = 0;
    const add = (name: string, data: Buffer) => {
      total += data.length;
      if (total > this.maxBytes)
        throw new AppError(
          413,
          'export_too_large',
          'L’export dépasse la taille maximale autorisée.',
        );
      entries.push({ name, data });
    };
    const dirOf = new Map(
      scope.map((f) => [f.id, `dossiers/${safeName(f.name)}-${f.id.slice(0, 8)}`]),
    );
    let documents = 0;
    for (const f of scope) {
      const dir = dirOf.get(f.id)!;
      const detail = await this.space.folder(s, f.id);
      const [procedures, contacts, docs, tasks] = await Promise.all([
        this.space.procedureList(s, f.id),
        this.space.contactList(s, f.id),
        this.space.documentList(s, f.id),
        this.db.taskInstance.findMany({
          where: { activationId: s.activationId, folderId: f.id },
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
        }),
      ]);
      const docNames = new Set<string>();
      const links: string[] = [];
      for (const d of docs) {
        const opened = await this.space.openDocument(s, d.id, undefined, correlationId);
        let name = safeName(d.name);
        if (docNames.has(name)) name = `${d.id.slice(0, 8)}-${name}`;
        docNames.add(name);
        add(`${dir}/documents/${name}`, await drain(opened.stream));
        links.push(`<li><a href="documents/${encodeURIComponent(name)}">${esc(d.name)}</a></li>`);
        documents += 1;
      }
      add(`${dir}/instructions.md`, Buffer.from(detail.instructions, 'utf8'));
      add(
        `${dir}/index.html`,
        Buffer.from(
          page(
            detail.name,
            `<p><a href="../../index.html">Retour à l’index</a></p><h1>${esc(detail.name)}</h1>` +
              (detail.description ? `<p>${esc(detail.description)}</p>` : '') +
              `<h2>Instructions</h2><pre>${esc(detail.instructions)}</pre>` +
              (detail.bitwardenRefs.length
                ? `<h2>Références Bitwarden</h2><ul>${detail.bitwardenRefs.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`
                : '') +
              (procedures.length
                ? `<h2>Procédures</h2>${procedures.map((p) => `<h3>${esc(p.title)}</h3><pre>${esc(p.body)}</pre>`).join('')}`
                : '') +
              (contacts.length
                ? `<h2>Contacts</h2><ul>${contacts
                    .map(
                      (c) =>
                        `<li>${esc(c.contact.name)}${c.contact.company ? ` (${esc(c.contact.company)})` : ''} — ${esc(
                          [c.contact.phone, ...c.contact.emails].filter(Boolean).join(', '),
                        )}</li>`,
                    )
                    .join('')}</ul>`
                : '') +
              (tasks.length
                ? `<h2>Démarches</h2><ul>${tasks.map((t) => `<li>${esc(t.title)} — ${t.status}</li>`).join('')}</ul>`
                : '') +
              (links.length ? `<h2>Documents</h2><ul>${links.join('')}</ul>` : ''),
          ),
          'utf8',
        ),
      );
    }
    const generated = this.clock.now();
    add(
      'index.html',
      Buffer.from(
        page(
          'Export documentaire',
          `<h1>Export documentaire de ${esc(owner.firstName)}</h1><p>Généré le ${esc(generated.toISOString())}. ` +
            `Ne contient que les dossiers auxquels vous avez accès. Conservez ce fichier en lieu sûr.</p><ul>${scope
              .map((f) => `<li><a href="${dirOf.get(f.id)}/index.html">${esc(f.name)}</a></li>`)
              .join('')}</ul>`,
        ),
        'utf8',
      ),
    );
    await this.audit.record({
      actor: auditActor(s),
      type: 'referent.export',
      result: 'success',
      correlationId,
      metadata: { folders: scope.length, documents, bytes: total },
    });
    return buildZip(entries, generated);
  }

  /** Dossier choisi et ses descendants visibles. */
  private within(all: FolderSummary[], rootId: string): FolderSummary[] {
    const keep = new Set([rootId]);
    for (let grew = true; grew;) {
      grew = false;
      for (const f of all)
        if (f.parentId && keep.has(f.parentId) && !keep.has(f.id)) {
          keep.add(f.id);
          grew = true;
        }
    }
    return all.filter((f) => keep.has(f.id));
  }
}
