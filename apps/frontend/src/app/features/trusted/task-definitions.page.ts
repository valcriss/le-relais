import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { FolderPriority, TaskDefinitionView, TrustedUserSummary } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { FoldersApi } from '../../core/folders-api';
import { TrustedApi } from '../../core/trusted-api';
import { PageHeaderComponent } from '../../design-system';
import { PRIORITY_LABEL } from '../referent/labels';

/** Démarches préparées d'un dossier : priorité, échéance relative à l'activation, responsable et prérequis. */
@Component({
  selector: 'rl-task-definitions-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    PageHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header
      title="Démarches préparées"
      subtitle="Elles sont instanciées à chaque activation du plan ; une dépendance peut viser un autre dossier"
      [crumbs]="[
        { label: 'Dossiers', link: '/dossiers' },
        { label: 'Dossier', link: '/dossiers/' + folderId },
        { label: 'Démarches' },
      ]"
    />
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (notice()) {
      <p role="status">{{ notice() }}</p>
    }
    <ul>
      @for (t of tasks(); track t.id) {
        <li>
          <strong>{{ t.title }}</strong> — {{ priority(t.priority) }}
          @if (t.dueAfterDays !== null) {
            , échéance J+{{ t.dueAfterDays }}
          }
          @if (t.prerequisiteIds.length) {
            , {{ t.prerequisiteIds.length }} prérequis
          }
          <button mat-button type="button" [disabled]="busy()" (click)="remove(t)">
            Supprimer<span class="sr-only"> {{ t.title }}</span>
          </button>
        </li>
      } @empty {
        <li>Aucune démarche préparée.</li>
      }
    </ul>
    <form (submit)="add($event)">
      <h2>Ajouter une démarche</h2>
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
        <select [formControl]="prio">
          @for (p of priorities; track p) {
            <option [value]="p">{{ priority(p) }}</option>
          }
        </select>
      </label>
      <mat-form-field appearance="outline">
        <mat-label>Échéance (jours après l’activation, facultatif)</mat-label>
        <input matInput type="number" min="0" max="3650" [formControl]="due" />
      </mat-form-field>
      <label>
        Responsable
        <select [formControl]="assignee">
          <option value="">Aucun</option>
          @for (p of people(); track p.id) {
            <option [value]="p.id">{{ p.displayName }}</option>
          }
        </select>
      </label>
      <fieldset>
        <legend>Prérequis (démarches de ce dossier)</legend>
        @for (t of tasks(); track t.id) {
          <label>
            <input type="checkbox" [checked]="prereq().has(t.id)" (change)="toggle(t.id)" />
            {{ t.title }}
          </label>
        }
      </fieldset>
      <div class="actions">
        <button mat-flat-button type="submit" [disabled]="busy() || title.invalid">Ajouter</button>
      </div>
    </form>
  `,
})
export class TaskDefinitionsPage implements OnInit {
  private readonly api = inject(TrustedApi);
  private readonly folders = inject(FoldersApi);
  protected readonly folderId = inject(ActivatedRoute).snapshot.paramMap.get('id') ?? '';
  protected readonly tasks = signal<TaskDefinitionView[]>([]);
  protected readonly people = signal<TrustedUserSummary[]>([]);
  protected readonly prereq = signal(new Set<string>());
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly busy = signal(false);
  protected readonly title = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required],
  });
  protected readonly description = new FormControl('', { nonNullable: true });
  protected readonly prio = new FormControl<FolderPriority>('normal', { nonNullable: true });
  protected readonly due = new FormControl<number | null>(null);
  protected readonly assignee = new FormControl('', { nonNullable: true });
  protected readonly priorities: FolderPriority[] = ['low', 'normal', 'high', 'critical'];
  protected readonly priority = (p: string) => PRIORITY_LABEL[p] ?? p;

  async ngOnInit(): Promise<void> {
    await this.run(async () => {
      this.tasks.set(await this.api.taskDefinitions(this.folderId));
      this.people.set(await this.folders.trustedUsers());
    });
  }

  protected toggle(id: string): void {
    this.prereq.update((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  }

  protected add(e: Event): Promise<void> {
    e.preventDefault();
    return this.run(async () => {
      await this.api.createTask(this.folderId, {
        title: this.title.value.trim(),
        description: this.description.value,
        priority: this.prio.value,
        ...(this.due.value !== null ? { dueAfterDays: this.due.value } : {}),
        ...(this.assignee.value ? { assigneeId: this.assignee.value } : {}),
        prerequisiteIds: [...this.prereq()],
      });
      this.title.reset();
      this.description.reset();
      this.due.reset();
      this.prereq.set(new Set());
      this.tasks.set(await this.api.taskDefinitions(this.folderId));
      this.notice.set('Démarche ajoutée.');
    });
  }

  protected remove(t: TaskDefinitionView): Promise<void> {
    return this.run(async () => {
      await this.api.deleteTask(t.id);
      this.tasks.set(await this.api.taskDefinitions(this.folderId));
      this.notice.set('Démarche supprimée.');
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
