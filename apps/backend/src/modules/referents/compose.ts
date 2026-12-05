import type { Db } from '../../db.js';
import type { Clock } from '../../shared/clock.js';
import type { Keyring } from '../../shared/keyring.js';
import type { Courier } from '../continuity/infrastructure/courier.js';
import { AccessService } from '../folders/application/access.service.js';
import type { ContactService } from '../folders/application/contact.service.js';
import type { DocumentService } from '../folders/application/document.service.js';
import type { FolderService } from '../folders/application/folder.service.js';
import type { ProcedureService } from '../folders/application/procedure.service.js';
import type { AuditService } from '../identity/application/audit.service.js';
import { ReferentAccess } from './application/access.service.js';
import { DbReferentDirectory } from './application/directory.js';
import { ExportService } from './application/export.service.js';
import { SpaceService } from './application/space.service.js';
import { TaskService } from './application/task.service.js';
import { TrustedService } from './application/trusted.service.js';

export interface ReferentsWiring {
  db: Db;
  clock: Clock;
  keyring: Keyring;
  courier: Courier;
  audit: AuditService;
  lockedDown: () => Promise<boolean>;
  maxExportBytes: number;
}

/** Briques sans HTTP : partagées par le serveur et le worker (annuaire, instanciation des tâches à l'activation). */
export function composeDirectory(w: Pick<ReferentsWiring, 'db' | 'clock' | 'keyring' | 'audit'>) {
  const directory = new DbReferentDirectory(w.db, w.keyring, w.clock);
  const tasks = new TaskService(w.db, w.clock, new AccessService(w.db), w.audit);
  return { directory, tasks, hook: tasks.hook() };
}

export interface FolderServices {
  access: AccessService;
  folders: FolderService;
  procedures: ProcedureService;
  contacts: ContactService;
  documents: DocumentService;
}

export function composeReferents(
  w: ReferentsWiring,
  f: FolderServices,
  shared: ReturnType<typeof composeDirectory>,
) {
  const trusted = new TrustedService(w.db, w.clock, w.keyring, w.courier, w.audit);
  const referentAccess = new ReferentAccess(
    w.db,
    w.clock,
    w.keyring,
    w.courier,
    w.audit,
    w.lockedDown,
  );
  const space = new SpaceService(w.db, f.access, f.folders, f.procedures, f.contacts, f.documents);
  const exports = new ExportService(
    w.db,
    w.clock,
    f.access,
    referentAccess,
    space,
    w.audit,
    w.maxExportBytes,
  );
  return { trusted, access: referentAccess, space, exports, tasks: shared.tasks };
}
