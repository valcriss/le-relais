import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TEMPLATES, type FieldSpec } from '@relais/contracts';
import { flush, type } from '../auth/dom.testing';
import { TemplateFieldsComponent } from './template-fields';

@Component({
  imports: [TemplateFieldsComponent],
  template: `<rl-template-fields [fields]="fields" [(value)]="value" />`,
})
class Host {
  fields: readonly FieldSpec[] = [];
  value = signal<Record<string, unknown>>({});
}

const spec = (id: string) => TEMPLATES.find((t) => t.id === id)!.fields;

async function mount(fields: readonly FieldSpec[], value: Record<string, unknown> = {}) {
  const f = TestBed.createComponent(Host);
  f.componentInstance.fields = fields;
  f.componentInstance.value.set(value);
  f.detectChanges();
  await flush(f);
  return { f, host: f.componentInstance, el: f.nativeElement as HTMLElement };
}

const fire = (el: Element, event: string) => el.dispatchEvent(new Event(event));

describe('TemplateFieldsComponent', () => {
  it('rend tous les types de champs du template Contrat', async () => {
    const { el } = await mount(spec('contract'), { provider: 'Opérateur', amountCents: 1990 });
    expect(el.querySelectorAll('mat-form-field')).toHaveLength(3);
    expect(el.querySelectorAll('select')).toHaveLength(2);
    expect(el.querySelector('textarea')).not.toBeNull();
    expect(el.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('1990');
    expect(el.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe('Opérateur');
    expect(el.querySelector('input[type="date"]')).not.toBeNull();
  });

  it('collecte les valeurs : texte, nombre, liste déroulante, Markdown ; retire les champs vidés', async () => {
    const { f, host, el } = await mount(spec('contract'));
    type(el, 'input[type="text"]', 'Opérateur');
    type(el, 'input[type="number"]', '1990');
    type(el, 'input[type="date"]', '2027-01-31');
    const selects = el.querySelectorAll('select');
    (selects[0] as HTMLSelectElement).value = 'EUR';
    fire(selects[0]!, 'change');
    el.querySelector('textarea')!.value = 'Résilier par courrier';
    fire(el.querySelector('textarea')!, 'input');
    await flush(f);
    expect(host.value()).toEqual({
      provider: 'Opérateur',
      amountCents: 1990,
      currency: 'EUR',
      dueDate: '2027-01-31',
      cancellationProcedure: 'Résilier par courrier',
    });
    type(el, 'input[type="number"]', '');
    type(el, 'input[type="text"]', '');
    expect(host.value()).not.toHaveProperty('amountCents');
    expect(host.value()).not.toHaveProperty('provider');
  });

  it('gère une liste : ajout (valeur de liste valide d’office), saisie, retrait', async () => {
    const { f, host, el } = await mount(spec('server'));
    const add = Array.from(el.querySelectorAll('button')).find((b) =>
      /Ajouter/.test(b.textContent!),
    )!;
    add.click();
    await flush(f);
    expect(host.value()['resources']).toEqual([{ kind: 'container' }]);
    type(el, 'fieldset input', 'web');
    await flush(f);
    const kind = el.querySelector<HTMLSelectElement>('fieldset select')!;
    kind.value = 'database';
    fire(kind, 'change');
    await flush(f);
    expect(host.value()['resources']).toEqual([{ kind: 'database', name: 'web' }]);
    expect(el.querySelector<HTMLInputElement>('fieldset input')?.value).toBe('web');
    add.click();
    await flush(f);
    expect((host.value()['resources'] as unknown[]).length).toBe(2);
    Array.from(el.querySelectorAll('button'))
      .find((b) => /Retirer/.test(b.textContent!))!
      .click();
    await flush(f);
    expect((host.value()['resources'] as unknown[]).length).toBe(1);
    Array.from(el.querySelectorAll('button'))
      .find((b) => /Retirer/.test(b.textContent!))!
      .click();
    await flush(f);
    expect(host.value()).not.toHaveProperty('resources');
  });

  it('une valeur absente ou nulle s’affiche vide, une liste non tableau est ignorée', async () => {
    const { el } = await mount(spec('domain'), { registrar: null, dns: 12 } as never);
    expect(el.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe('');
    const server = await mount(spec('server'), { resources: 'x' });
    expect(server.el.querySelectorAll('fieldset .row')).toHaveLength(0);
  });

  it('types d’entrée : url, date, nombre', async () => {
    const { el } = await mount(spec('application'));
    expect(el.querySelector('input[type="url"]')).not.toBeNull();
    const c = await mount(spec('contract'));
    expect(c.el.querySelector('input[type="number"]')).not.toBeNull();
  });
});
