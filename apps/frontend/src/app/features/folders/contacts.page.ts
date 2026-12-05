import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { ContactSummary } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { FoldersApi } from '../../core/folders-api';
import { EmptyStateComponent, IconComponent, PageHeaderComponent } from '../../design-system';

const blank = () => ({
  name: '',
  company: '',
  role: '',
  emails: '',
  phone: '',
  address: '',
  notes: '',
});

/** Annuaire global des contacts (administrateur) ; l'association aux dossiers se fait depuis chaque dossier. */
@Component({
  selector: 'rl-contacts-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    EmptyStateComponent,
    IconComponent,
    PageHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './folders.scss',
  template: `
    <rl-page-header
      title="Contacts"
      subtitle="Annuaire global : une personne ou un prestataire peut être associé à plusieurs dossiers"
    >
      <button mat-flat-button type="button" (click)="startNew()">
        <rl-icon name="plus" /> Nouveau contact
      </button>
    </rl-page-header>

    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }

    @if (editing() !== null) {
      <h2>{{ editing() === '' ? 'Nouveau contact' : 'Modifier le contact' }}</h2>
      <form [formGroup]="form" (submit)="save($event)">
        <mat-form-field appearance="outline">
          <mat-label>Nom</mat-label>
          <input matInput formControlName="name" maxlength="200" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Entreprise</mat-label>
          <input matInput formControlName="company" maxlength="200" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Rôle</mat-label>
          <input matInput formControlName="role" maxlength="200" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Adresses e-mail (séparées par des virgules)</mat-label>
          <input matInput formControlName="emails" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Téléphone</mat-label>
          <input matInput formControlName="phone" maxlength="50" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Adresse postale (facultative)</mat-label>
          <input matInput formControlName="address" maxlength="500" />
        </mat-form-field>
        <div class="field">
          <label for="contact-notes">Notes</label>
          <textarea id="contact-notes" rows="4" formControlName="notes" maxlength="5000"></textarea>
        </div>
        <div class="actions">
          <button mat-flat-button type="submit" [disabled]="busy()">Enregistrer</button>
          <button mat-button type="button" (click)="cancel()">Annuler</button>
        </div>
      </form>
    }

    @if (loaded() && contacts().length === 0) {
      <rl-empty-state
        icon="users"
        title="Aucun contact"
        message="Ajoutez les personnes et prestataires à joindre en cas de besoin."
      />
    } @else {
      <table class="rl-table">
        <caption class="sr-only">
          Annuaire des contacts
        </caption>
        <thead>
          <tr>
            <th scope="col">Nom</th>
            <th scope="col">Entreprise et rôle</th>
            <th scope="col">Coordonnées</th>
            <th scope="col"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          @for (c of contacts(); track c.id) {
            <tr>
              <td>{{ c.name }}</td>
              <td>{{ [c.company, c.role].filter(present).join(' — ') }}</td>
              <td>{{ [c.emails.join(', '), c.phone].filter(present).join(' · ') }}</td>
              <td>
                <button mat-button type="button" (click)="edit(c)">
                  Modifier<span class="sr-only"> {{ c.name }}</span>
                </button>
                <button mat-button type="button" (click)="remove(c)">
                  Supprimer<span class="sr-only"> {{ c.name }}</span>
                </button>
              </td>
            </tr>
          }
        </tbody>
      </table>
    }
  `,
})
export class ContactsPage implements OnInit {
  private readonly api = inject(FoldersApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly contacts = signal<ContactSummary[]>([]);
  protected readonly loaded = signal(false);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  /** null : pas de formulaire ; '' : création ; sinon identifiant du contact modifié. */
  protected readonly editing = signal<string | null>(null);
  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    company: new FormControl('', { nonNullable: true }),
    role: new FormControl('', { nonNullable: true }),
    emails: new FormControl('', { nonNullable: true }),
    phone: new FormControl('', { nonNullable: true }),
    address: new FormControl('', { nonNullable: true }),
    notes: new FormControl('', { nonNullable: true }),
  });

  protected readonly present = (s: string) => s.length > 0;

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  private async load(): Promise<void> {
    try {
      this.contacts.set(await this.api.contacts());
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.loaded.set(true);
    }
  }

  protected startNew(): void {
    this.form.reset(blank());
    this.editing.set('');
  }

  protected edit(c: ContactSummary): void {
    this.form.reset({ ...c, emails: c.emails.join(', ') });
    this.editing.set(c.id);
  }

  protected cancel(): void {
    this.editing.set(null);
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    if (this.form.invalid) {
      this.error.set('Le nom du contact est obligatoire.');
      return;
    }
    const v = this.form.getRawValue();
    const body = {
      ...v,
      name: v.name.trim(),
      emails: v.emails
        .split(',')
        .map((e) => e.trim())
        .filter((e) => e.length > 0),
    };
    this.busy.set(true);
    try {
      const id = this.editing();
      await (id ? this.api.updateContact(id, body) : this.api.createContact(body));
      this.editing.set(null);
      this.error.set('');
      await this.load();
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove(c: ContactSummary): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Supprimer le contact',
      message: `« ${c.name} » sera retiré de l’annuaire et de tous les dossiers associés.`,
      confirmLabel: 'Supprimer',
    });
    if (!ok) return;
    try {
      await this.api.deleteContact(c.id);
      await this.load();
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
