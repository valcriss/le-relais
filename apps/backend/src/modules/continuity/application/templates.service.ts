import type { Db } from '../../../db.js';
import { notFound, validation } from '../../../shared/errors.js';
import {
  DEFAULT_TEMPLATES,
  SAMPLE_VALUES,
  TEMPLATE_KEYS,
  type NotificationKey,
  type TemplateBody,
  renderTemplate,
  validateTemplate,
} from '../domain/templates.js';

export interface TemplateView {
  key: NotificationKey;
  label: string;
  variables: readonly string[];
  subject: string;
  text: string;
  html: string;
  customized: boolean;
  version: number;
}

const isKey = (k: string): k is NotificationKey => (TEMPLATE_KEYS as readonly string[]).includes(k);

/** Modèles d'e-mail : valeurs par défaut du code, surcharges validées en base (jamais de variable libre). */
export class TemplateService {
  constructor(private readonly db: Db) {}

  private key(k: string): NotificationKey {
    if (!isKey(k)) throw notFound();
    return k;
  }

  async get(k: string): Promise<TemplateView> {
    const key = this.key(k);
    const def = DEFAULT_TEMPLATES[key];
    const row = await this.db.notificationTemplate.findUnique({ where: { key } });
    return {
      key,
      label: def.label,
      variables: def.variables,
      subject: row?.subject ?? def.subject,
      text: row?.text ?? def.text,
      html: row?.html ?? def.html,
      customized: !!row,
      version: row?.version ?? 0,
    };
  }

  async list(): Promise<TemplateView[]> {
    return Promise.all(TEMPLATE_KEYS.map((k) => this.get(k)));
  }

  async put(k: string, body: TemplateBody): Promise<TemplateView> {
    const key = this.key(k);
    const error = validateTemplate(DEFAULT_TEMPLATES[key].variables, body);
    if (error) throw validation(error);
    await this.db.notificationTemplate.upsert({
      where: { key },
      create: { key, ...body },
      update: { ...body, version: { increment: 1 } },
    });
    return this.get(key);
  }

  async reset(k: string): Promise<TemplateView> {
    const key = this.key(k);
    await this.db.notificationTemplate.deleteMany({ where: { key } });
    return this.get(key);
  }

  /** Aperçu d'un brouillon (ou du modèle courant) avec des données fictives : aucun envoi. */
  async preview(k: string, draft: Partial<TemplateBody>): Promise<TemplateBody> {
    const current = await this.get(k);
    const body = {
      subject: draft.subject ?? current.subject,
      text: draft.text ?? current.text,
      html: draft.html ?? current.html,
    };
    const error = validateTemplate(current.variables, body);
    if (error) throw validation(error);
    return renderTemplate(body, SAMPLE_VALUES);
  }
}
