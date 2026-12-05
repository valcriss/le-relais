import type {
  ContactInput,
  ContactSummary,
  FolderContactLink,
  FolderContactRequest,
} from '@relais/contracts';
import type { Db } from '../../../db.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { notFound } from '../../../shared/errors.js';
import type { AuditService } from '../../identity/application/audit.service.js';
import type { AccessService, Subject } from './access.service.js';
import type { Actor } from './folder.service.js';

type ContactRow = Prisma.ContactGetPayload<object>;

const toSummary = (c: ContactRow): ContactSummary => ({
  id: c.id,
  name: c.name,
  company: c.company,
  role: c.role,
  emails: c.emails,
  phone: c.phone,
  address: c.address,
  notes: c.notes,
});

const toData = (i: Partial<ContactInput>) => ({
  ...(i.name !== undefined ? { name: i.name.trim() } : {}),
  ...(i.company !== undefined ? { company: i.company } : {}),
  ...(i.role !== undefined ? { role: i.role } : {}),
  ...(i.emails !== undefined ? { emails: i.emails } : {}),
  ...(i.phone !== undefined ? { phone: i.phone } : {}),
  ...(i.address !== undefined ? { address: i.address } : {}),
  ...(i.notes !== undefined ? { notes: i.notes } : {}),
});

/**
 * Annuaire global (administrateur) et associations aux dossiers. Un contact n'est exposé à une personne de
 * confiance que par une association à un dossier qu'elle peut lire : jamais l'annuaire complet.
 */
export class ContactService {
  constructor(
    private readonly db: Db,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<ContactSummary[]> {
    return (await this.db.contact.findMany({ orderBy: [{ name: 'asc' }, { id: 'asc' }] })).map(
      toSummary,
    );
  }

  async create(input: ContactInput, a: Actor): Promise<ContactSummary> {
    const row = await this.db.contact.create({
      data: { name: input.name.trim(), ...toData(input) },
    });
    await this.record(a, 'contact.create', row.id);
    return toSummary(row);
  }

  async update(id: string, input: Partial<ContactInput>, a: Actor): Promise<ContactSummary> {
    if (!(await this.db.contact.findUnique({ where: { id }, select: { id: true } })))
      throw notFound();
    const row = await this.db.contact.update({ where: { id }, data: toData(input) });
    await this.record(a, 'contact.update', id);
    return toSummary(row);
  }

  async remove(id: string, a: Actor): Promise<void> {
    const res = await this.db.contact.deleteMany({ where: { id } });
    if (res.count !== 1) throw notFound();
    await this.record(a, 'contact.delete', id);
  }

  async forFolder(subject: Subject, folderId: string): Promise<FolderContactLink[]> {
    await this.access.assertRead(subject, folderId);
    const rows = await this.db.folderContact.findMany({
      where: { folderId },
      include: { contact: true },
      orderBy: [{ priority: 'asc' }, { contactId: 'asc' }],
    });
    return rows.map((r) => ({
      contact: toSummary(r.contact),
      role: r.role,
      priority: r.priority,
      circumstances: r.circumstances,
    }));
  }

  async link(
    folderId: string,
    contactId: string,
    input: FolderContactRequest,
    a: Actor,
  ): Promise<void> {
    const [folder, contact] = await Promise.all([
      this.db.folder.findUnique({ where: { id: folderId }, select: { id: true } }),
      this.db.contact.findUnique({ where: { id: contactId }, select: { id: true } }),
    ]);
    if (!folder || !contact) throw notFound();
    const data = {
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.circumstances !== undefined ? { circumstances: input.circumstances } : {}),
    };
    await this.db.folderContact.upsert({
      where: { folderId_contactId: { folderId, contactId } },
      create: { folderId, contactId, ...data },
      update: data,
    });
    await this.record(a, 'contact.link', contactId, folderId);
  }

  async unlink(folderId: string, contactId: string, a: Actor): Promise<void> {
    const res = await this.db.folderContact.deleteMany({ where: { folderId, contactId } });
    if (res.count !== 1) throw notFound();
    await this.record(a, 'contact.unlink', contactId, folderId);
  }

  private record(a: Actor, type: string, contactId: string, folderId?: string) {
    return this.audit.record({
      actor: a.ownerId,
      type,
      result: 'success',
      correlationId: a.correlationId,
      resource: `contact:${contactId}`,
      ...(folderId ? { metadata: { folderId } } : {}),
    });
  }
}
