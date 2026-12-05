/** Modèles d'e-mail (docs/05) : variables autorisées, validation et rendu avec échappement. */
export const TEMPLATE_KEYS = [
  'confirmation_request',
  'reminder_1',
  'reminder_2',
  'activation_notice',
  'takeover_notice',
  'delivery_test',
  'test_address_verify',
] as const;
export type NotificationKey = (typeof TEMPLATE_KEYS)[number];

const CYCLE_VARS = [
  'owner.firstName',
  'portal.url',
  'lastConfirmation.date',
  'absence.days',
  'confirmation.url',
] as const;
const REFERENT_VARS = [
  'owner.firstName',
  'contact.firstName',
  'portal.url',
  'lastConfirmation.date',
  'absence.days',
] as const;

export interface TemplateDef {
  key: NotificationKey;
  label: string;
  variables: readonly string[];
  subject: string;
  text: string;
  html: string;
}

const html = (body: string): string =>
  `<p>${body.split('\n\n').join('</p><p>').split('\n').join('<br>')}</p>`;

function def(
  key: NotificationKey,
  label: string,
  variables: readonly string[],
  subject: string,
  text: string,
): TemplateDef {
  return { key, label, variables, subject, text, html: html(text) };
}

export const DEFAULT_TEMPLATES: Record<NotificationKey, TemplateDef> = {
  confirmation_request: def(
    'confirmation_request',
    'Demande de confirmation',
    CYCLE_VARS,
    'Merci de confirmer que tout va bien',
    'Bonjour {{owner.firstName}},\n\nVotre dernière confirmation date du {{lastConfirmation.date}} ({{absence.days}} jours). Pour confirmer que tout va bien, ouvrez ce lien puis validez :\n{{confirmation.url}}\n\nSans confirmation, des relances suivront.',
  ),
  reminder_1: def(
    'reminder_1',
    'Première relance',
    CYCLE_VARS,
    'Rappel : confirmez que tout va bien',
    'Bonjour {{owner.firstName}},\n\nNous n’avons pas reçu votre confirmation ({{absence.days}} jours depuis le {{lastConfirmation.date}}). Confirmez ici :\n{{confirmation.url}}',
  ),
  reminder_2: def(
    'reminder_2',
    'Dernière relance',
    CYCLE_VARS,
    'Dernier rappel avant activation du plan',
    'Bonjour {{owner.firstName}},\n\nCeci est la dernière relance : sans confirmation de votre part, le plan de continuité sera activé et vos proches de confiance seront prévenus. Confirmez ici :\n{{confirmation.url}}',
  ),
  activation_notice: def(
    'activation_notice',
    'Activation du plan (personnes de confiance)',
    [...REFERENT_VARS, 'access.url'],
    'Le plan de continuité de {{owner.firstName}} est activé',
    'Bonjour {{contact.firstName}},\n\n{{owner.firstName}} n’a pas confirmé sa situation depuis {{absence.days}} jours (dernière confirmation : {{lastConfirmation.date}}). Le plan de continuité est activé.\n\nVotre lien d’accès personnel (ne le partagez pas) :\n{{access.url}}\n\nPortail : {{portal.url}}',
  ),
  takeover_notice: def(
    'takeover_notice',
    'Reprise de contrôle',
    REFERENT_VARS,
    '{{owner.firstName}} a repris le contrôle',
    'Bonjour {{contact.firstName}},\n\n{{owner.firstName}} a repris le contrôle : le plan de continuité est désactivé et vos accès sont fermés.',
  ),
  delivery_test: def(
    'delivery_test',
    'Test de délivrabilité',
    CYCLE_VARS,
    'Test de délivrabilité Le Relais',
    'Bonjour {{owner.firstName}},\n\nCeci est un message de test de délivrabilité (données fictives). Indiquez dans l’administration s’il est arrivé en boîte principale, en courrier indésirable ou pas du tout.\n\nLien fictif : {{confirmation.url}}',
  ),
  test_address_verify: def(
    'test_address_verify',
    'Vérification d’une adresse de test',
    ['owner.firstName', 'verification.code'],
    'Code de vérification Le Relais',
    'Bonjour {{owner.firstName}},\n\nCode de vérification de cette adresse de test : {{verification.code}}\nIl expire dans 15 minutes.',
  ),
};

const PLACEHOLDER = /\{\{\s*([A-Za-z.]+)\s*\}\}/g;
const FORBIDDEN_HTML = /<\s*(script|iframe|object|embed)\b|javascript:/i;

export interface TemplateBody {
  subject: string;
  text: string;
  html: string;
}

/** Erreurs de validation d'un modèle : variable inconnue, accolades mal formées, HTML actif, tailles. */
export function validateTemplate(allowed: readonly string[], body: TemplateBody): string | null {
  if (!body.subject.trim() || body.subject.length > 200)
    return 'L’objet doit faire de 1 à 200 caractères.';
  if (/[\r\n]/.test(body.subject)) return 'L’objet ne peut pas contenir de saut de ligne.';
  if (body.text.length > 20_000 || body.html.length > 50_000) return 'Le modèle est trop long.';
  if (FORBIDDEN_HTML.test(body.html))
    return 'Le HTML ne peut contenir ni script, ni cadre, ni lien javascript.';
  for (const part of [body.subject, body.text, body.html]) {
    const names = [...part.matchAll(PLACEHOLDER)].map((m) => m[1]!);
    const unknown = names.find((n) => !allowed.includes(n));
    if (unknown) return `Variable non autorisée : ${unknown}.`;
    if (part.replace(PLACEHOLDER, '').match(/\{\{|\}\}/)) return 'Accolades « {{ }} » mal formées.';
  }
  return null;
}

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** Rendu : valeurs absentes = vide, HTML échappé, aucun saut de ligne dans l'objet (pas d'injection d'en-tête). */
export function renderTemplate(body: TemplateBody, values: Record<string, string>): TemplateBody {
  const raw = (n: string) => (values[n] ?? '').replace(CONTROL, '');
  return {
    subject: body.subject.replace(PLACEHOLDER, (_m, n: string) => raw(n).replace(/[\r\n]+/g, ' ')),
    text: body.text.replace(PLACEHOLDER, (_m, n: string) => raw(n)),
    html: body.html.replace(PLACEHOLDER, (_m, n: string) => escapeHtml(raw(n))),
  };
}

/** Données fictives pour l'aperçu et les tests : jamais de vrai lien ni d'identité réelle. */
export const SAMPLE_VALUES: Record<string, string> = {
  'owner.firstName': 'Camille',
  'contact.firstName': 'Alex',
  'portal.url': 'https://exemple.invalid/portail',
  'lastConfirmation.date': '1 janvier 2027',
  'absence.days': '30',
  'confirmation.url': 'https://exemple.invalid/confirmation#fictif',
  'verification.code': '123456',
};
