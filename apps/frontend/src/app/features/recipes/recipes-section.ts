import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
  output,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import type {
  AgentView,
  DestinationView,
  JobStatus,
  JobView,
  RecipeDefinition,
  RecipeStep,
  RecipeView,
} from '@relais/contracts';
import { AgentsApi } from '../../core/agents-api';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { RecipesApi } from '../../core/recipes-api';
import { StatusBadgeComponent, type StatusKind } from '../../design-system';

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  QUEUED: 'En attente',
  RUNNING: 'En cours',
  SUCCEEDED: 'Réussie',
  FAILED: 'Échec',
  CANCELED: 'Annulée',
  UNKNOWN: 'État inconnu',
};
export const JOB_STATUS_KIND: Record<JobStatus, StatusKind> = {
  QUEUED: 'info',
  RUNNING: 'info',
  SUCCEEDED: 'success',
  FAILED: 'danger',
  CANCELED: 'warning',
  UNKNOWN: 'warning',
};
const ACTIVE: JobStatus[] = ['QUEUED', 'RUNNING'];
const POLL_MS = 3000;

const ERROR_LABEL: Record<string, string> = {
  command_failed: 'une commande a échoué',
  undo_failed: 'le rétablissement d’une commande a échoué : vérifiez l’état du service',
  deposit_failed: 'le dépôt sur une destination a échoué',
  destination_missing: 'une destination a été supprimée',
  console_restarted: 'la console a redémarré pendant l’exécution',
  disk_full: 'espace disque insuffisant',
  timeout: 'délai dépassé',
  agent_unavailable: 'agent indisponible',
  integrity_failed: 'contrôle d’intégrité en échec',
};

interface StepDraft {
  kind: 'files' | 'command';
  resourceId: string;
  path: string;
  exclude: string;
  commandId: string;
  undoCommandId: string;
}

const emptyStep = (kind: StepDraft['kind']): StepDraft => ({
  kind,
  resourceId: '',
  path: '',
  exclude: '',
  commandId: '',
  undoCommandId: '',
});

/** Recettes de sauvegarde d'un dossier : éditeur, lancement, historique des exécutions (interrogation). */
@Component({
  selector: 'rl-recipes-section',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    StatusBadgeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <h2 id="recettes">Recettes de sauvegarde</h2>
    <p class="rl-muted">
      Une recette archive des répertoires et lance des commandes préautorisées par l’agent, puis
      dépose l’archive sur une ou plusieurs destinations. Aucune commande libre n’est possible.
    </p>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (recipes().length > 0) {
      <table class="rl-table">
        <caption class="sr-only">
          Recettes de ce dossier
        </caption>
        <thead>
          <tr>
            <th scope="col">Nom</th>
            <th scope="col">Agent</th>
            <th scope="col">Planification</th>
            <th scope="col">Dernière exécution</th>
            <th scope="col"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          @for (r of recipes(); track r.id) {
            <tr>
              <td>
                {{ r.name }}
                @if (r.disruptive) {
                  <rl-status-badge kind="warning">Perturbante</rl-status-badge>
                }
              </td>
              <td>{{ r.agentName }}</td>
              <td>{{ schedule(r) }}</td>
              <td>{{ r.lastRunAt ? date(r.lastRunAt) : 'jamais' }}</td>
              <td>
                <button mat-button type="button" (click)="run(r)" [disabled]="busy()">
                  Lancer<span class="sr-only"> {{ r.name }}</span>
                </button>
                <button
                  mat-button
                  type="button"
                  (click)="select(r)"
                  [attr.aria-pressed]="selected()?.id === r.id"
                >
                  Historique<span class="sr-only"> de {{ r.name }}</span>
                </button>
                <button mat-button type="button" (click)="edit(r)">
                  Modifier<span class="sr-only"> {{ r.name }}</span>
                </button>
                <button mat-button type="button" (click)="remove(r)">
                  Supprimer<span class="sr-only"> {{ r.name }}</span>
                </button>
              </td>
            </tr>
          }
        </tbody>
      </table>
    } @else {
      <p class="rl-muted">Aucune recette.</p>
    }

    @if (selected(); as s) {
      <h3>Exécutions de « {{ s.name }} »</h3>
      @if (jobs().length === 0) {
        <p class="rl-muted">Aucune exécution.</p>
      }
      @for (j of jobs(); track j.id) {
        <section class="rl-job" [attr.aria-label]="'Exécution du ' + date(j.createdAt)">
          <p>
            <rl-status-badge [kind]="jobKind(j)">{{ jobLabel(j) }}</rl-status-badge>
            {{ date(j.createdAt) }} · {{ j.trigger === 'schedule' ? 'planifiée' : 'manuelle' }} ·
            version
            {{ j.recipeVersion }}
            @if (j.errorCode) {
              <span class="rl-error"> — {{ errorLabel(j.errorCode) }}</span>
            }
            @if (active(j)) {
              <button mat-button type="button" (click)="cancel(j)" [disabled]="j.cancelRequested">
                {{ j.cancelRequested ? 'Annulation demandée' : 'Annuler' }}
              </button>
            }
          </p>
          <ol>
            @for (st of j.steps; track st.position) {
              <li>
                {{ st.label }} —
                <span class="rl-muted">{{ stepLabel(st.status) }}</span>
                @if (detailText(st.detail); as d) {
                  <span class="rl-muted"> ({{ d }})</span>
                }
              </li>
            }
          </ol>
        </section>
      }
    }

    <h3>{{ editing() ? 'Modifier la recette' : 'Nouvelle recette' }}</h3>
    @if (usable().length === 0) {
      <p class="rl-muted">
        Aucun agent actif ne déclare de ressource. <a routerLink="/agents">Enrôler un agent</a>.
      </p>
    } @else {
      <form [formGroup]="form" (submit)="save($event)" aria-label="Éditeur de recette">
        <mat-form-field appearance="outline">
          <mat-label>Nom de la recette</mat-label>
          <input matInput formControlName="name" maxlength="120" />
        </mat-form-field>
        <div class="field">
          <label for="recipe-agent">Agent</label>
          <select
            id="recipe-agent"
            formControlName="agentId"
            (change)="steps.set([]); destinationIds.set([])"
          >
            <option value="">Choisir…</option>
            @for (a of usable(); track a.id) {
              <option [value]="a.id">{{ a.name }}</option>
            }
          </select>
        </div>

        <h4>Étapes</h4>
        @for (s of steps(); track $index; let i = $index) {
          <fieldset class="rl-step">
            <legend>Étape {{ i + 1 }} — {{ s.kind === 'files' ? 'Fichiers' : 'Commande' }}</legend>
            @if (s.kind === 'files') {
              <div class="row">
                <div class="field">
                  <label [for]="'step-res-' + i">Ressource</label>
                  <select
                    [id]="'step-res-' + i"
                    [value]="s.resourceId"
                    (change)="patch(i, { resourceId: val($event) })"
                  >
                    <option value="">Choisir…</option>
                    @for (r of filesResources(); track r.id) {
                      <option [value]="r.id">{{ r.label }}</option>
                    }
                  </select>
                </div>
                <div class="field">
                  <label [for]="'step-path-' + i">Sous-dossier (relatif)</label>
                  <input
                    [id]="'step-path-' + i"
                    [value]="s.path"
                    maxlength="1024"
                    (input)="patch(i, { path: val($event) })"
                  />
                </div>
              </div>
              <div class="field">
                <label [for]="'step-ex-' + i">Exclusions (une par ligne, ex. *.tmp)</label>
                <textarea
                  [id]="'step-ex-' + i"
                  rows="2"
                  [value]="s.exclude"
                  (input)="patch(i, { exclude: val($event) })"
                ></textarea>
              </div>
            } @else {
              <div class="row">
                <div class="field">
                  <label [for]="'step-cmd-' + i">Commande préautorisée</label>
                  <select
                    [id]="'step-cmd-' + i"
                    [value]="s.commandId"
                    (change)="patch(i, { commandId: val($event), undoCommandId: '' })"
                  >
                    <option value="">Choisir…</option>
                    @for (c of commands(); track c.id) {
                      <option [value]="c.id">
                        {{ c.label }}{{ c.disruptive ? ' (perturbante)' : '' }}
                      </option>
                    }
                  </select>
                </div>
                @if (isDisruptive(s.commandId)) {
                  <div class="field">
                    <label [for]="'step-undo-' + i">Rétablissement (toujours exécuté)</label>
                    <select
                      [id]="'step-undo-' + i"
                      [value]="s.undoCommandId"
                      (change)="patch(i, { undoCommandId: val($event) })"
                    >
                      <option value="">Choisir…</option>
                      @for (c of commands(); track c.id) {
                        <option [value]="c.id">{{ c.label }}</option>
                      }
                    </select>
                  </div>
                }
              </div>
            }
            <button mat-button type="button" (click)="removeStep(i)">
              Retirer l’étape {{ i + 1 }}
            </button>
          </fieldset>
        }
        <div class="actions">
          <button mat-stroked-button type="button" (click)="addStep('files')">
            Ajouter une étape de fichiers
          </button>
          <button mat-stroked-button type="button" (click)="addStep('command')">
            Ajouter une commande
          </button>
        </div>

        <h4>Destinations</h4>
        @for (d of agentDestinations(); track d.id) {
          <label class="rl-check">
            <input
              type="checkbox"
              [checked]="destinationIds().includes(d.id)"
              (change)="toggleDestination(d.id)"
            />
            {{ d.name }} <span class="rl-muted">({{ d.resourceLabel }})</span>
          </label>
        } @empty {
          <p class="rl-muted">
            Aucune destination pour cet agent : déclarez-en une sur la page Agents.
          </p>
        }

        <div class="row">
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Archives conservées</mat-label>
            <input matInput type="number" min="1" max="365" formControlName="keepLast" />
            <mat-hint>Les archives protégées ne sont jamais supprimées.</mat-hint>
          </mat-form-field>
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Planification (toutes les N heures)</mat-label>
            <input matInput type="number" min="1" max="8760" formControlName="everyHours" />
            <mat-hint>Vide : lancement manuel. Impossible avec une commande perturbante.</mat-hint>
          </mat-form-field>
        </div>
        <label class="rl-check">
          <input type="checkbox" formControlName="encrypt" /> Chiffrer l’archive (AES-256)
        </label>
        <label class="rl-check">
          <input type="checkbox" formControlName="allowSharing" /> Autoriser le partage par lien
          temporaire
        </label>
        <div class="actions">
          <button mat-flat-button type="submit" [disabled]="busy() || form.invalid">
            {{ editing() ? 'Enregistrer' : 'Créer la recette' }}
          </button>
          @if (editing()) {
            <button mat-button type="button" (click)="reset()">Annuler la modification</button>
          }
        </div>
      </form>
    }
  `,
})
export class RecipesSection {
  readonly folderId = input.required<string>();
  /** Aucune exécution active : de nouvelles archives ont pu être produites. */
  readonly jobsSettled = output<void>();
  private readonly api = inject(RecipesApi);
  private readonly agentsApi = inject(AgentsApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly recipes = signal<RecipeView[]>([]);
  protected readonly agents = signal<AgentView[]>([]);
  protected readonly destinations = signal<DestinationView[]>([]);
  protected readonly selected = signal<RecipeView | null>(null);
  protected readonly jobs = signal<JobView[]>([]);
  protected readonly editing = signal<RecipeView | null>(null);
  protected readonly steps = signal<StepDraft[]>([]);
  protected readonly destinationIds = signal<string[]>([]);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    agentId: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    keepLast: new FormControl(7, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(365)],
    }),
    everyHours: new FormControl<number | null>(null, [Validators.min(1), Validators.max(8760)]),
    encrypt: new FormControl(false, { nonNullable: true }),
    allowSharing: new FormControl(false, { nonNullable: true }),
  });
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    effect(() => {
      void this.load(this.folderId());
    });
    inject(DestroyRef).onDestroy(() => this.stopPolling());
  }

  protected usable = () =>
    this.agents().filter((a) => a.status !== 'revoked' && a.status !== 'pending');
  private agent = () => this.agents().find((a) => a.id === this.form.controls.agentId.value);
  protected filesResources = () =>
    (this.agent()?.resources ?? []).filter((r) => r.kind === 'files');
  protected commands = () => (this.agent()?.resources ?? []).filter((r) => r.kind === 'command');
  protected agentDestinations = () =>
    this.destinations().filter((d) => d.agentId === this.form.controls.agentId.value);
  protected isDisruptive = (id: string) => this.commands().find((c) => c.id === id)?.disruptive;
  protected active = (j: JobView) => ACTIVE.includes(j.status);
  protected jobKind = (j: JobView) => JOB_STATUS_KIND[j.status];
  protected jobLabel = (j: JobView) => JOB_STATUS_LABEL[j.status];
  protected errorLabel = (code: string) => ERROR_LABEL[code] ?? code;
  protected date = (iso: string) =>
    new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' }).format(
      new Date(iso),
    );
  protected schedule = (r: RecipeView) =>
    r.definition.everyHours === null ? 'Manuelle' : `Toutes les ${r.definition.everyHours} h`;
  protected stepLabel = (s: string) =>
    ({
      PENDING: 'à faire',
      RUNNING: 'en cours',
      OK: 'terminée',
      FAILED: 'échec',
      SKIPPED: 'ignorée',
    })[s] ?? s;
  protected val = (e: Event) => (e.target as HTMLInputElement).value;

  protected detailText(d: Record<string, unknown>): string {
    const parts: string[] = [];
    if (typeof d['bytes'] === 'number') parts.push(`${d['bytes']} octets`);
    if (typeof d['files'] === 'number') parts.push(`${d['files']} fichiers`);
    if (typeof d['code'] === 'string') parts.push(this.errorLabel(d['code']));
    if (typeof d['exitCode'] === 'number') parts.push(`code de sortie ${d['exitCode']}`);
    if (typeof d['stderrTail'] === 'string' && d['stderrTail']) parts.push(d['stderrTail']);
    return parts.join(', ');
  }

  private async load(folderId: string): Promise<void> {
    try {
      const [recipes, agents, destinations] = await Promise.all([
        this.api.recipes(folderId),
        this.agentsApi.agents(),
        this.api.destinations(),
      ]);
      this.recipes.set(recipes);
      this.agents.set(agents);
      this.destinations.set(destinations);
      const sel = this.selected();
      if (sel) this.selected.set(recipes.find((r) => r.id === sel.id) ?? null);
      this.error.set('');
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  // ----- Historique et interrogation -----

  protected async select(r: RecipeView): Promise<void> {
    if (this.selected()?.id === r.id) {
      this.selected.set(null);
      this.stopPolling();
      return;
    }
    this.selected.set(r);
    await this.refreshJobs();
  }

  private async refreshJobs(): Promise<void> {
    const sel = this.selected();
    if (!sel) return;
    try {
      this.jobs.set(await this.api.jobs(sel.id));
    } catch (e) {
      this.error.set(toProblem(e).message);
      return;
    }
    // Interrogation tant qu'une exécution est active ; arrêt dès qu'il n'y en a plus.
    if (this.jobs().some((j) => this.active(j))) this.startPolling();
    else {
      this.stopPolling();
      void this.load(this.folderId());
      this.jobsSettled.emit();
    }
  }

  private startPolling(): void {
    this.timer ??= setInterval(() => void this.refreshJobs(), POLL_MS);
  }

  private stopPolling(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  protected async run(r: RecipeView): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Lancer la sauvegarde',
      message: r.disruptive
        ? `« ${r.name} » arrête temporairement un service sur ${r.agentName}. Il sera rétabli à la fin, même en cas d’échec.`
        : `« ${r.name} » va s’exécuter sur ${r.agentName}.`,
      confirmLabel: 'Lancer',
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      const job = await this.dialogs.withReauth(() => this.api.run(r.id));
      if (job) {
        this.selected.set(r);
        this.jobs.set([job]);
        await this.refreshJobs();
      }
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async cancel(j: JobView): Promise<void> {
    try {
      await this.api.cancel(j.id);
      await this.refreshJobs();
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  // ----- Éditeur -----

  protected addStep(kind: StepDraft['kind']): void {
    this.steps.update((s) => [...s, emptyStep(kind)]);
  }

  protected removeStep(i: number): void {
    this.steps.update((s) => s.filter((_, k) => k !== i));
  }

  protected patch(i: number, p: Partial<StepDraft>): void {
    this.steps.update((s) => s.map((x, k) => (k === i ? { ...x, ...p } : x)));
  }

  protected toggleDestination(id: string): void {
    this.destinationIds.update((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  }

  protected edit(r: RecipeView): void {
    this.editing.set(r);
    this.form.setValue({
      name: r.name,
      agentId: r.agentId,
      keepLast: r.definition.keepLast,
      everyHours: r.definition.everyHours,
      encrypt: r.definition.encrypt,
      allowSharing: r.definition.allowSharing,
    });
    this.form.controls.agentId.disable();
    this.destinationIds.set([...r.definition.destinationIds]);
    this.steps.set(
      r.definition.steps.map((s) =>
        s.kind === 'files'
          ? {
              ...emptyStep('files'),
              resourceId: s.resourceId,
              path: s.path,
              exclude: s.exclude.join('\n'),
            }
          : {
              ...emptyStep('command'),
              commandId: s.commandId,
              undoCommandId: s.undoCommandId ?? '',
            },
      ),
    );
  }

  protected reset(): void {
    this.editing.set(null);
    this.form.reset({ keepLast: 7, everyHours: null, encrypt: false, allowSharing: false });
    this.form.controls.agentId.enable();
    this.steps.set([]);
    this.destinationIds.set([]);
  }

  private definition(): RecipeDefinition {
    const v = this.form.getRawValue();
    const steps: RecipeStep[] = this.steps().map((s) =>
      s.kind === 'files'
        ? {
            kind: 'files',
            resourceId: s.resourceId,
            path: s.path.trim(),
            exclude: s.exclude
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean),
          }
        : {
            kind: 'command',
            commandId: s.commandId,
            ...(s.undoCommandId ? { undoCommandId: s.undoCommandId } : {}),
          },
    );
    return {
      steps,
      encrypt: v.encrypt,
      destinationIds: this.destinationIds(),
      keepLast: Number(v.keepLast),
      everyHours:
        v.everyHours === null || String(v.everyHours) === '' ? null : Number(v.everyHours),
      allowSharing: v.allowSharing,
    };
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    if (this.form.invalid) return;
    const v = this.form.getRawValue();
    this.busy.set(true);
    try {
      const cur = this.editing();
      if (cur) {
        await this.api.updateRecipe(cur.id, { name: v.name.trim(), definition: this.definition() });
      } else {
        await this.api.createRecipe(this.folderId(), {
          name: v.name.trim(),
          agentId: v.agentId,
          definition: this.definition(),
        });
      }
      this.reset();
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove(r: RecipeView): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Supprimer la recette',
      message: `« ${r.name} » et son historique seront supprimés. Les archives doivent l’être auparavant.`,
      confirmLabel: 'Supprimer',
    });
    if (!ok) return;
    try {
      await this.dialogs.withReauth(() => this.api.deleteRecipe(r.id));
      if (this.selected()?.id === r.id) this.selected.set(null);
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
