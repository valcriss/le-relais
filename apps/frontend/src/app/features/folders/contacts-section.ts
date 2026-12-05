import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import type { ContactSummary, FolderContactLink } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { FoldersApi } from '../../core/folders-api';

/** Contacts associés à un dossier : rôle, priorité et circonstances de contact propres au dossier. */
@Component({
  selector: 'rl-contacts-section',
  imports: [ReactiveFormsModule, RouterLink, MatButtonModule, MatFormFieldModule, MatInputModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './folders.scss',
  template: `
    <h2 id="contacts">Contacts associés</h2>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (links().length > 0) {
      <table class="rl-table">
        <caption class="sr-only">
          Contacts associés à ce dossier
        </caption>
        <thead>
          <tr>
            <th scope="col">Priorité</th>
            <th scope="col">Contact</th>
            <th scope="col">Rôle et circonstances</th>
            <th scope="col"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          @for (l of links(); track l.contact.id) {
            <tr>
              <td>{{ l.priority }}</td>
              <td>
                {{ l.contact.name }}
                <span class="rl-muted"
                  >{{ l.contact.emails.join(', ') }} {{ l.contact.phone }}</span
                >
              </td>
              <td>{{ [l.role, l.circumstances].filter(present).join(' — ') }}</td>
              <td>
                <button mat-button type="button" (click)="unlink(l)">
                  Dissocier<span class="sr-only"> {{ l.contact.name }}</span>
                </button>
              </td>
            </tr>
          }
        </tbody>
      </table>
    } @else {
      <p class="rl-muted">Aucun contact associé.</p>
    }

    @if (available().length > 0) {
      <form [formGroup]="form" (submit)="link($event)" aria-label="Associer un contact">
        <div class="field">
          <label for="link-contact">Contact à associer</label>
          <select id="link-contact" formControlName="contactId">
            <option value="">Choisir…</option>
            @for (c of available(); track c.id) {
              <option [value]="c.id">{{ c.name }}</option>
            }
          </select>
        </div>
        <div class="row">
          <mat-form-field appearance="outline">
            <mat-label>Rôle pour ce dossier</mat-label>
            <input matInput formControlName="role" maxlength="200" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Priorité (0 = premier à joindre)</mat-label>
            <input matInput type="number" formControlName="priority" min="0" max="1000" />
          </mat-form-field>
        </div>
        <mat-form-field appearance="outline">
          <mat-label>Circonstances de contact</mat-label>
          <input matInput formControlName="circumstances" maxlength="1000" />
        </mat-form-field>
        <div class="actions">
          <button mat-stroked-button type="submit">Associer le contact</button>
        </div>
      </form>
    } @else {
      <p class="rl-muted">
        Tous les contacts de l’<a routerLink="/contacts">annuaire</a> sont déjà associés, ou
        l’annuaire est vide.
      </p>
    }
  `,
})
export class ContactsSection {
  readonly folderId = input.required<string>();
  private readonly api = inject(FoldersApi);
  protected readonly links = signal<FolderContactLink[]>([]);
  protected readonly available = signal<ContactSummary[]>([]);
  protected readonly error = signal('');
  protected readonly form = new FormGroup({
    contactId: new FormControl('', { nonNullable: true }),
    role: new FormControl('', { nonNullable: true }),
    priority: new FormControl(0, { nonNullable: true }),
    circumstances: new FormControl('', { nonNullable: true }),
  });

  constructor() {
    effect(() => {
      void this.load(this.folderId());
    });
  }

  protected readonly present = (s: string) => s.length > 0;

  private async load(folderId: string): Promise<void> {
    try {
      const [links, all] = await Promise.all([
        this.api.folderContacts(folderId),
        this.api.contacts(),
      ]);
      this.links.set(links);
      const linked = new Set(links.map((l) => l.contact.id));
      this.available.set(all.filter((c) => !linked.has(c.id)));
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected async link(event: Event): Promise<void> {
    event.preventDefault();
    const { contactId, ...rest } = this.form.getRawValue();
    if (!contactId) {
      this.error.set('Choisissez un contact.');
      return;
    }
    await this.run(() => this.api.linkContact(this.folderId(), contactId, rest));
    this.form.reset({ contactId: '', role: '', priority: 0, circumstances: '' });
  }

  protected unlink(l: FolderContactLink): Promise<void> {
    return this.run(() => this.api.unlinkContact(this.folderId(), l.contact.id));
  }

  private async run(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
      this.error.set('');
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
