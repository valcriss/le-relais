import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { FieldSpec } from '@relais/contracts';
import { IconComponent } from '../../design-system';

type Values = Record<string, unknown>;

const text = (e: Event): string => (e.target as HTMLInputElement | HTMLSelectElement).value;

/**
 * Champs spécifiques d'un template, générés depuis sa description (contrats partagés). Le serveur reste
 * l'autorité de validation : ce composant ne fait que collecter les valeurs.
 */
@Component({
  selector: 'rl-template-fields',
  imports: [MatButtonModule, MatFormFieldModule, MatInputModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './folders.scss',
  template: `
    @for (f of fields(); track f.key) {
      @switch (f.type) {
        @case ('select') {
          <div class="field">
            <label [for]="'f-' + f.key">{{ f.label }}</label>
            <select [id]="'f-' + f.key" [value]="str(f.key)" (change)="set(f.key, text($event))">
              <option value="">Non renseigné</option>
              @for (o of f.options; track o.value) {
                <option [value]="o.value" [selected]="o.value === str(f.key)">{{ o.label }}</option>
              }
            </select>
          </div>
        }
        @case ('markdown') {
          <div class="field">
            <label [for]="'f-' + f.key">{{ f.label }} (Markdown)</label>
            <textarea
              [id]="'f-' + f.key"
              rows="6"
              [value]="str(f.key)"
              (input)="set(f.key, text($event))"
            ></textarea>
          </div>
        }
        @case ('list') {
          <fieldset>
            <legend>{{ f.label }}</legend>
            @for (item of items(f.key); track $index; let i = $index) {
              <div class="row">
                @for (sub of f.itemFields; track sub.key) {
                  @if (sub.type === 'select') {
                    <select
                      [attr.aria-label]="sub.label + ' ' + (i + 1)"
                      (change)="setItem(f.key, i, sub.key, text($event))"
                    >
                      @for (o of sub.options; track o.value) {
                        <option [value]="o.value" [selected]="o.value === item[sub.key]">
                          {{ o.label }}
                        </option>
                      }
                    </select>
                  } @else {
                    <mat-form-field appearance="outline">
                      <mat-label>{{ sub.label }} {{ i + 1 }}</mat-label>
                      <input
                        matInput
                        [value]="'' + (item[sub.key] ?? '')"
                        (input)="setItem(f.key, i, sub.key, text($event))"
                      />
                    </mat-form-field>
                  }
                }
                <button mat-button type="button" (click)="removeItem(f.key, i)">
                  <rl-icon name="trash" /> Retirer<span class="sr-only">
                    l’élément {{ i + 1 }}</span
                  >
                </button>
              </div>
            }
            <button mat-stroked-button type="button" (click)="addItem(f.key, f)">
              <rl-icon name="plus" /> Ajouter
            </button>
          </fieldset>
        }
        @default {
          <mat-form-field appearance="outline">
            <mat-label>{{ f.label }}</mat-label>
            <input
              matInput
              [type]="inputType(f.type)"
              [value]="str(f.key)"
              (input)="set(f.key, text($event), f.type)"
            />
          </mat-form-field>
        }
      }
    }
  `,
})
export class TemplateFieldsComponent {
  readonly fields = input.required<readonly FieldSpec[]>();
  readonly value = model.required<Values>();

  protected readonly text = text;

  protected inputType(t: string): string {
    return t === 'date' ? 'date' : t === 'url' ? 'url' : t === 'money' ? 'number' : 'text';
  }

  protected str(key: string): string {
    const v = this.value()[key];
    return v === undefined || v === null ? '' : String(v);
  }

  protected items(key: string): Values[] {
    const v = this.value()[key];
    return Array.isArray(v) ? (v as Values[]) : [];
  }

  private patch(key: string, v: unknown): void {
    const next = { ...this.value() };
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) delete next[key];
    else next[key] = v;
    this.value.set(next);
  }

  protected set(key: string, raw: string, type = 'text'): void {
    this.patch(key, type === 'money' ? (raw === '' ? undefined : Number(raw)) : raw);
  }

  protected setItem(key: string, index: number, sub: string, raw: string): void {
    const list = this.items(key).map((i, n) => (n === index ? { ...i, [sub]: raw } : i));
    this.patch(key, list);
  }

  protected addItem(key: string, spec: FieldSpec): void {
    // Un nouvel élément reçoit la première valeur de ses listes déroulantes (valeur valide d'office).
    const blank: Values = {};
    for (const sub of spec.itemFields ?? [])
      if (sub.options?.[0]) blank[sub.key] = sub.options[0].value;
    this.patch(key, [...this.items(key), blank]);
  }

  protected removeItem(key: string, index: number): void {
    this.patch(
      key,
      this.items(key).filter((_, n) => n !== index),
    );
  }
}
