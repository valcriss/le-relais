import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type {
  DocumentSummary,
  FolderContactLink,
  FolderDetail,
  FileSourceView,
  FolderPriority,
  ProcedureSummary,
  TaskView,
} from '@relais/contracts';
import { toProblem } from '../../core/api';
import { ReferentApi } from '../../core/referent-api';
import { MarkdownComponent } from '../../design-system/markdown';
import { PageHeaderComponent } from '../../design-system';
import { SourceBrowser } from '../sources/source-browser';
import { PRIORITY_LABEL, STATUS_LABEL } from './labels';

/** Dossier : instructions, procédures, contacts, documents et démarches (création de tâches complémentaires). */
@Component({
  selector: 'rl-referent-folder-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MarkdownComponent,
    PageHeaderComponent,
    SourceBrowser,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (folder(); as f) {
      <rl-page-header
        [title]="f.name"
        [subtitle]="f.description"
        [crumbs]="[{ label: 'Dossiers', link: '/referent/dossiers' }, { label: f.name }]"
      />
      <section aria-labelledby="instructions">
        <h2 id="instructions">Instructions</h2>
        @if (f.instructions) {
          <rl-markdown [source]="f.instructions" />
        } @else {
          <p>Aucune instruction particulière.</p>
        }
        @if (f.bitwardenRefs.length) {
          <p>
            Références du coffre de mots de passe : {{ f.bitwardenRefs.join(', ') }}. Aucun mot de
            passe n’est affiché ici.
          </p>
        }
      </section>
      <section aria-labelledby="procedures">
        <h2 id="procedures">Procédures</h2>
        @for (p of procedures(); track p.id) {
          <article>
            <h3>{{ p.title }}</h3>
            <rl-markdown [source]="p.body" />
          </article>
        } @empty {
          <p>Aucune procédure.</p>
        }
      </section>
      <section aria-labelledby="contacts">
        <h2 id="contacts">Contacts</h2>
        <ul>
          @for (c of contacts(); track c.contact.id) {
            <li>
              {{ c.contact.name }}{{ c.contact.company ? ' (' + c.contact.company + ')' : '' }}
              @if (c.role) {
                — {{ c.role }}
              }
              @if (c.contact.phone) {
                · {{ c.contact.phone }}
              }
              @for (m of c.contact.emails; track m) {
                · {{ m }}
              }
              @if (c.circumstances) {
                <br /><span class="rl-muted">{{ c.circumstances }}</span>
              }
            </li>
          } @empty {
            <li>Aucun contact.</li>
          }
        </ul>
      </section>
      <section aria-labelledby="documents">
        <h2 id="documents">Documents</h2>
        <ul>
          @for (d of documents(); track d.id) {
            <li>
              <a [href]="docUrl(d.id)" download>{{ d.name }}</a> ({{ size(d.size) }})
            </li>
          } @empty {
            <li>Aucun document.</li>
          }
        </ul>
      </section>
      @if (sources().length > 0) {
        <section aria-labelledby="fichiers">
          <h2 id="fichiers">Fichiers des serveurs</h2>
          <ul>
            @for (s of sources(); track s.id) {
              <li>
                <button
                  type="button"
                  mat-button
                  [attr.aria-pressed]="selected()?.id === s.id"
                  (click)="selected.set(selected()?.id === s.id ? null : s)"
                >
                  {{ s.name }}
                </button>
                <span class="rl-muted">{{ s.agentName }} · {{ s.resourceLabel }}</span>
              </li>
            }
          </ul>
          @if (selected(); as s) {
            <rl-source-browser [source]="s" [api]="api" />
          }
        </section>
      }
      <section aria-labelledby="demarches">
        <h2 id="demarches">Démarches</h2>
        <ul>
          @for (t of tasks(); track t.id) {
            <li>
              <a [routerLink]="['/referent/demarches']" [queryParams]="{ t: t.id }">{{
                t.title
              }}</a>
              — {{ statusLabel(t.status) }}, {{ priorityLabel(t.priority) }}
            </li>
          } @empty {
            <li>Aucune démarche.</li>
          }
        </ul>
        <form (submit)="addTask($event)">
          <h3>Ajouter une démarche complémentaire</h3>
          <mat-form-field appearance="outline">
            <mat-label>Titre</mat-label>
            <input matInput [formControl]="title" maxlength="200" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Description</mat-label>
            <textarea matInput [formControl]="description" rows="3"></textarea>
          </mat-form-field>
          <label>
            Priorité
            <select [formControl]="priority">
              @for (p of priorities; track p) {
                <option [value]="p">{{ priorityLabel(p) }}</option>
              }
            </select>
          </label>
          <div class="actions">
            <button mat-flat-button type="submit" [disabled]="busy() || title.invalid">
              Ajouter
            </button>
          </div>
        </form>
      </section>
    }
  `,
})
export class ReferentFolderPage implements OnInit {
  protected readonly api = inject(ReferentApi);
  private readonly id = inject(ActivatedRoute).snapshot.paramMap.get('id') ?? '';
  protected readonly folder = signal<FolderDetail | null>(null);
  protected readonly procedures = signal<ProcedureSummary[]>([]);
  protected readonly contacts = signal<FolderContactLink[]>([]);
  protected readonly documents = signal<DocumentSummary[]>([]);
  protected readonly tasks = signal<TaskView[]>([]);
  protected readonly sources = signal<FileSourceView[]>([]);
  protected readonly selected = signal<FileSourceView | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly title = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.maxLength(200)],
  });
  protected readonly description = new FormControl('', { nonNullable: true });
  protected readonly priority = new FormControl<FolderPriority>('normal', { nonNullable: true });
  protected readonly priorities: FolderPriority[] = ['low', 'normal', 'high', 'critical'];
  protected readonly docUrl = (id: string) => this.api.documentUrl(id);
  protected readonly statusLabel = (s: TaskView['status']) => STATUS_LABEL[s];
  protected readonly priorityLabel = (p: string) => PRIORITY_LABEL[p] ?? p;
  protected readonly size = (n: number) =>
    n < 1024
      ? `${n} o`
      : n < 1048576
        ? `${Math.round(n / 1024)} Ko`
        : `${(n / 1048576).toFixed(1)} Mo`;

  async ngOnInit(): Promise<void> {
    try {
      const [f, p, c, d, t, src] = await Promise.all([
        this.api.folder(this.id),
        this.api.procedures(this.id),
        this.api.contacts(this.id),
        this.api.documents(this.id),
        this.api.tasks({ folderId: this.id }),
        this.api.sources(this.id),
      ]);
      this.folder.set(f);
      this.procedures.set(p);
      this.contacts.set(c);
      this.documents.set(d);
      this.tasks.set(t);
      this.sources.set(src);
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected async addTask(e: Event): Promise<void> {
    e.preventDefault();
    this.busy.set(true);
    this.error.set('');
    try {
      const t = await this.api.addTask(this.id, {
        title: this.title.value.trim(),
        description: this.description.value,
        priority: this.priority.value,
      });
      this.tasks.update((l) => [...l, t]);
      this.title.reset();
      this.description.reset();
    } catch (err) {
      this.error.set(toProblem(err).message);
    } finally {
      this.busy.set(false);
    }
  }
}
