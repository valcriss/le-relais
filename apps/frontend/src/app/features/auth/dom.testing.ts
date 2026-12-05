import type { ComponentFixture } from '@angular/core/testing';

/** Utilitaires de test DOM : saisie, clic par libellé, attente du rendu asynchrone. */
export async function flush<T>(f: ComponentFixture<T>): Promise<void> {
  await new Promise((r) => setTimeout(r));
  f.detectChanges();
}

export function type(el: HTMLElement, selector: string, value: string): void {
  const input = el.querySelector<HTMLInputElement>(selector);
  if (!input) throw new Error(`champ introuvable : ${selector}`);
  input.value = value;
  input.dispatchEvent(new Event('input'));
}

export function button(el: HTMLElement, label: RegExp): HTMLButtonElement {
  const b = Array.from(el.querySelectorAll('button')).find((x) => label.test(x.textContent ?? ''));
  if (!b) throw new Error(`bouton introuvable : ${label}`);
  return b;
}

export async function click<T>(f: ComponentFixture<T>, label: RegExp): Promise<void> {
  button(f.nativeElement as HTMLElement, label).click();
  await flush(f);
}

export async function submit<T>(f: ComponentFixture<T>): Promise<void> {
  (f.nativeElement as HTMLElement).querySelector('form')?.dispatchEvent(new Event('submit'));
  await flush(f);
}
