import type {
  ContactSummary,
  DirectoryEntry,
  DocumentSummary,
  FolderContactLink,
  FolderDetail,
  FolderSummary,
  ProcedureSummary,
  SearchResults,
} from '@relais/contracts';
import type { Db } from '../../../db.js';
import { validation } from '../../../shared/errors.js';
import type { AccessService, Subject } from '../../folders/application/access.service.js';
import type { ContactService } from '../../folders/application/contact.service.js';
import type { DocumentService } from '../../folders/application/document.service.js';
import type { FolderService } from '../../folders/application/folder.service.js';
import type { ProcedureService } from '../../folders/application/procedure.service.js';
import { type RefSession, auditActor } from './access.service.js';

const MAX_RESULTS = 20;

/** Notes des contacts : exposition aux référents non décidée par le propriétaire → jamais exposées. */
const withoutNotes = (c: ContactSummary): ContactSummary => ({ ...c, notes: '' });

/** Espace des personnes de confiance en LECTURE : tout passe par les services de dossiers avec le sujet « trusted ». */
export class SpaceService {
  constructor(
    private readonly db: Db,
    private readonly access: AccessService,
    private readonly folders: FolderService,
    private readonly procedures: ProcedureService,
    private readonly contacts: ContactService,
    private readonly documents: DocumentService,
  ) {}

  subject = (s: RefSession): Subject => ({ kind: 'trusted', trustedUserId: s.trustedUserId });

  listFolders(s: RefSession, search?: string): Promise<FolderSummary[]> {
    return this.folders.list(this.subject(s), search ? { search } : {});
  }

  folder(s: RefSession, id: string): Promise<FolderDetail> {
    return this.folders.get(this.subject(s), id);
  }

  procedureList(s: RefSession, folderId: string): Promise<ProcedureSummary[]> {
    return this.procedures.list(this.subject(s), folderId);
  }

  documentList(s: RefSession, folderId: string): Promise<DocumentSummary[]> {
    return this.documents.list(this.subject(s), folderId);
  }

  async contactList(s: RefSession, folderId: string): Promise<FolderContactLink[]> {
    const links = await this.contacts.forFolder(this.subject(s), folderId);
    return links.map((l) => ({ ...l, contact: withoutNotes(l.contact) }));
  }

  openDocument(s: RefSession, id: string, range: string | undefined, correlationId: string) {
    return this.documents.open(this.subject(s), id, range, {
      ownerId: auditActor(s),
      correlationId,
    });
  }

  /** Recherche globale : le filtrage par droits est dans les requêtes, jamais appliqué après coup. */
  async search(s: RefSession, q: string): Promise<SearchResults> {
    const term = q.trim();
    if (term.length < 2) throw validation('Saisissez au moins deux caractères.');
    const ids = await this.access.visibleFolderIds(s.trustedUserId);
    const ilike = (field: string) => ({
      [field]: { contains: term, mode: 'insensitive' as const },
    });
    const inFolders = { in: ids };
    const [folders, procedures, documents, links, tasks] = await Promise.all([
      this.db.folder.findMany({
        where: { id: inFolders, OR: [ilike('name'), ilike('description')] },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
        take: MAX_RESULTS,
      }),
      this.db.procedure.findMany({
        where: { folderId: inFolders, OR: [ilike('title'), ilike('body')] },
        select: { id: true, folderId: true, title: true },
        take: MAX_RESULTS,
      }),
      this.db.document.findMany({
        where: { folderId: inFolders, ...ilike('name') },
        select: { id: true, folderId: true, name: true },
        take: MAX_RESULTS,
      }),
      this.db.folderContact.findMany({
        where: { folderId: inFolders, contact: ilike('name') },
        select: { contactId: true, folderId: true, contact: { select: { name: true } } },
        take: MAX_RESULTS,
      }),
      this.db.taskInstance.findMany({
        where: { activationId: s.activationId, folderId: inFolders, ...ilike('title') },
        select: { id: true, folderId: true, title: true },
        take: MAX_RESULTS,
      }),
    ]);
    return {
      folders,
      procedures,
      documents,
      contacts: links.map((l) => ({ id: l.contactId, folderId: l.folderId, name: l.contact.name })),
      tasks,
    };
  }

  /** Annuaire : soi-même et les personnes qui ont choisi de partager leurs coordonnées. */
  async directory(s: RefSession): Promise<DirectoryEntry[]> {
    const rows = await this.db.trustedUser.findMany({
      where: { OR: [{ id: s.trustedUserId }, { shareContact: true }] },
      include: { emails: { where: { verifiedAt: { not: null } }, orderBy: { email: 'asc' } } },
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      displayName: r.displayName,
      label: r.label,
      phone: r.phone,
      emails: r.emails.map((e) => e.email),
      self: r.id === s.trustedUserId,
    }));
  }
}
