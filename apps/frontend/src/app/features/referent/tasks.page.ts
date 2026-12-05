import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { type TaskDetail, type TaskStatus, TASK_STATUSES, type TaskView } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { ReferentApi } from '../../core/referent-api';
import { EmptyStateComponent, PageHeaderComponent } from '../../design-system';
import { PRIORITY_LABEL, STATUS_LABEL } from './labels';

/** Démarches : liste filtrable, changement d'état, commentaires et historique. Les tâches d'origine sont en lecture seule. */
@Component({
  selector: 'rl-referent-tasks-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    PageHeaderComponent,
    EmptyStateComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header
      title="Démarches"
      subtitle="Les actions à mener, dans l’ordre des dépendances"
    />
    <div class="row">
      <label>
        État
        <select aria-label="Filtrer par état" [formControl]="status" (change)="load()">
          <option value="">Tous</option>
          @for (s of statuses; track s) {
            <option [value]="s">{{ label(s) }}</option>
          }
        </select>
      </label>
      <label>
        <input type="checkbox" [formControl]="mine" (change)="load()" /> Seulement celles qui me
        sont confiées
      </label>
    </div>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (notice()) {
      <p role="status">{{ notice() }}</p>
    }
    @if (tasks().length === 0 && loaded()) {
      <rl-empty-state icon="list-checks" title="Aucune démarche" message="Rien ne correspond." />
    }
    <ul class="tree">
      @for (t of tasks(); track t.id) {
        <li>
          <button
            mat-button
            type="button"
            (click)="open(t.id)"
            [attr.aria-pressed]="current()?.id === t.id"
          >
            {{ t.title }}
          </button>
          — {{ label(t.status) }}, {{ priority(t.priority) }}, {{ t.folderName }}
          @if (t.dueAt) {
            , à faire avant le {{ date(t.dueAt) }}
          }
        </li>
      }
    </ul>
    @if (current(); as t) {
      <section aria-labelledby="detail">
        <h2 id="detail">{{ t.title }}</h2>
        <p>{{ t.description }}</p>
        @if (t.assigneeName) {
          <p>Confiée à {{ t.assigneeName }}.</p>
        }
        @if (t.blockedBy.length || t.hiddenBlockers) {
          <p role="status">
            À terminer d’abord :
            @for (b of t.blockedBy; track b.id) {
              {{ b.title }}{{ ' ' }}
            }
            @if (t.hiddenBlockers) {
              ({{ t.hiddenBlockers }} autre(s) démarche(s) hors de votre périmètre)
            }
          </p>
        }
        <label>
          État
          <select aria-label="Nouvel état de la démarche" [formControl]="next">
            @for (s of statuses; track s) {
              <option [value]="s">{{ label(s) }}</option>
            }
          </select>
        </label>
        <button mat-flat-button type="button" [disabled]="busy()" (click)="move()">
          Mettre à jour l’état
        </button>
        <form (submit)="send($event)">
          <mat-form-field appearance="outline">
            <mat-label>Commentaire</mat-label>
            <textarea matInput [formControl]="comment" rows="3"></textarea>
          </mat-form-field>
          <div class="actions">
            <button mat-stroked-button type="submit" [disabled]="busy() || !comment.value.trim()">
              Commenter
            </button>
          </div>
        </form>
        <h3>Historique</h3>
        <ul>
          @for (e of t.events; track $index) {
            <li>
              {{ date(e.at) }} — {{ e.actor }} :
              @if (e.type === 'status' && e.toStatus) {
                {{ e.fromStatus ? label(e.fromStatus) + ' → ' : '' }}{{ label(e.toStatus) }}
              }
              @if (e.comment) {
                {{ e.comment }}
              }
            </li>
          } @empty {
            <li>Aucun événement.</li>
          }
        </ul>
      </section>
    }
  `,
})
export class ReferentTasksPage implements OnInit {
  private readonly api = inject(ReferentApi);
  private readonly wanted = inject(ActivatedRoute).snapshot.queryParamMap.get('t');
  protected readonly tasks = signal<TaskView[]>([]);
  protected readonly current = signal<TaskDetail | null>(null);
  protected readonly loaded = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly statuses = TASK_STATUSES;
  protected readonly status = new FormControl<TaskStatus | ''>('', { nonNullable: true });
  protected readonly mine = new FormControl(false, { nonNullable: true });
  protected readonly next = new FormControl<TaskStatus>('TODO', { nonNullable: true });
  protected readonly comment = new FormControl('', { nonNullable: true });
  protected readonly label = (s: TaskStatus) => STATUS_LABEL[s];
  protected readonly priority = (p: string) => PRIORITY_LABEL[p] ?? p;
  protected readonly date = (iso: string) => new Date(iso).toLocaleDateString('fr-FR');

  async ngOnInit(): Promise<void> {
    await this.load();
    if (this.wanted) await this.open(this.wanted);
  }

  protected async load(): Promise<void> {
    this.error.set('');
    try {
      const s = this.status.value;
      this.tasks.set(await this.api.tasks({ ...(s ? { status: s } : {}), mine: this.mine.value }));
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.loaded.set(true);
    }
  }

  protected async open(id: string): Promise<void> {
    this.error.set('');
    try {
      const t = await this.api.task(id);
      this.current.set(t);
      this.next.setValue(t.status);
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected async move(): Promise<void> {
    const cur = this.current();
    if (!cur) return;
    await this.run(async () => {
      this.current.set(await this.api.setStatus(cur.id, this.next.value));
      this.notice.set('État mis à jour.');
      await this.load();
    });
  }

  protected async send(e: Event): Promise<void> {
    e.preventDefault();
    const cur = this.current();
    if (!cur) return;
    await this.run(async () => {
      this.current.set(await this.api.comment(cur.id, this.comment.value.trim()));
      this.comment.reset();
      this.notice.set('Commentaire ajouté.');
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      await action();
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }
}
