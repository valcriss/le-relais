import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TEMPLATES,
  SAMPLE_VALUES,
  TEMPLATE_KEYS,
  renderTemplate,
  validateTemplate,
} from './templates.js';

describe('modèles par défaut', () => {
  it.each(TEMPLATE_KEYS)('%s : valide et rendu sans variable résiduelle', (key) => {
    const t = DEFAULT_TEMPLATES[key];
    expect(validateTemplate(t.variables, t)).toBeNull();
    const out = renderTemplate(t, SAMPLE_VALUES);
    for (const part of [out.subject, out.text, out.html]) expect(part).not.toContain('{{');
  });
  it('aucun modèle d’absence temporaire', () => {
    expect(TEMPLATE_KEYS.some((k) => /temp|absence/.test(k))).toBe(false);
  });
});

describe('validation', () => {
  const ok = { subject: 'Objet {{owner.firstName}}', text: 'Bonjour', html: '<p>Bonjour</p>' };
  const vars = ['owner.firstName'];
  it('accepte un modèle correct', () => expect(validateTemplate(vars, ok)).toBeNull());
  it.each([
    [{ ...ok, subject: '' }, 'objet'],
    [{ ...ok, subject: 'x'.repeat(201) }, 'objet'],
    [{ ...ok, subject: 'a\nb' }, 'saut de ligne'],
    [{ ...ok, text: 'x'.repeat(20_001) }, 'trop long'],
    [{ ...ok, html: '<script>1</script>' }, 'HTML'],
    [{ ...ok, html: '<a href="javascript:x">' }, 'HTML'],
    [{ ...ok, text: '{{inconnue}}' }, 'non autorisée'],
    [{ ...ok, html: '{{ owner.firstName' }, 'mal formées'],
  ])('refuse %j', (body, mot) => {
    expect(validateTemplate(vars, body)).toContain(mot);
  });
});

describe('rendu', () => {
  it('échappe le HTML, nettoie l’objet et les caractères de contrôle', () => {
    const out = renderTemplate(
      {
        subject: 'Salut {{owner.firstName}}',
        text: '{{owner.firstName}}|{{ absence.days }}',
        html: '<b>{{owner.firstName}}</b>',
      },
      { 'owner.firstName': '<i>A</i>\r\nBcc: x\u0001', 'absence.days': '5' },
    );
    expect(out.subject).toBe('Salut <i>A</i> Bcc: x');
    expect(out.subject).not.toMatch(/[\r\n]/);
    expect(out.html).toBe('<b>&#60;i&#62;A&#60;/i&#62;\nBcc: x</b>');
    expect(out.text).toContain('|5');
  });
  it('variable absente : vide', () => {
    expect(renderTemplate({ subject: 'a{{x}}b', text: '', html: '' }, {}).subject).toBe('ab');
  });
});
