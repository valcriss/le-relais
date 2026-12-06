import type { Db } from '../../db.js';
import type { Clock } from '../../shared/clock.js';
import type { Keyring } from '../../shared/keyring.js';
import type { AuditService } from '../identity/application/audit.service.js';
import { ContinuityService } from './application/continuity.service.js';
import { DeliveryService } from './application/delivery.service.js';
import { NotificationService, type TxtResolver } from './application/notification.service.js';
import {
  type ActivationHook,
  type Logger,
  RealRecipients,
  type ReferentDirectory,
} from './application/ports.js';
import { SimulationService } from './application/simulation.service.js';
import { TemplateService } from './application/templates.service.js';
import type { Courier } from './infrastructure/courier.js';

export interface ContinuityWiring {
  db: Db;
  clock: Clock;
  keyring: Keyring;
  courier: Courier;
  referents: ReferentDirectory;
  audit: AuditService;
  publicUrl: string;
  smtpUrl: string | undefined;
  mailFrom: string;
  log: Logger;
  resolver?: TxtResolver;
  hook?: ActivationHook;
  /** Maintenance / mode sécurisé : suspend la remise des e-mails. */
  paused?: () => Promise<boolean>;
}

/** Assemblage commun au serveur HTTP et au worker : mêmes services, mêmes contrôles d'isolation. */
export function composeContinuity(w: ContinuityWiring) {
  const recipients = new RealRecipients(w.db, w.referents);
  const templates = new TemplateService(w.db);
  const delivery = new DeliveryService(
    w.db,
    w.clock,
    w.keyring,
    w.courier,
    templates,
    recipients,
    w.referents,
    w.audit,
    w.publicUrl,
    w.log,
    w.paused,
  );
  const continuity = new ContinuityService(
    w.db,
    w.clock,
    w.keyring,
    w.courier,
    w.referents,
    w.audit,
    w.log,
    w.hook,
  );
  const notifications = new NotificationService(
    w.db,
    w.clock,
    w.keyring,
    w.courier,
    templates,
    recipients,
    w.audit,
    w.smtpUrl,
    w.mailFrom,
    w.resolver,
  );
  const simulations = new SimulationService(
    w.db,
    w.clock,
    w.keyring,
    delivery,
    recipients,
    w.audit,
  );
  return { recipients, templates, delivery, continuity, notifications, simulations };
}
