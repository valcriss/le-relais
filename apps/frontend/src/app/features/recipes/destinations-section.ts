import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { AgentView, DestinationView } from '@relais/contracts';
import { AgentsApi } from '../../core/agents-api';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { RecipesApi } from '../../core/recipes-api';

/** Destinations de sauvegarde : répertoires « archives » déclarés par la politique locale d'un agent. */
@Component({
  selector: 'rl-destinations-section',
  imports: [ReactiveFormsModule, MatButtonModule, MatFormFieldModule, MatInputModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <h2 id="destinations">Destinations de sauvegarde</h2>
    <p class="rl-muted">
      Répertoires locaux où un agent dépose les archives. La console n’en choisit jamais le chemin :
      il est déclaré dans la politique de l’agent.
    </p>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (destinations().length > 0) {
      <ul>
        @for (d of destinations(); track d.id) {
          <li>
            {{ d.name }} — {{ d.agentName }} · {{ d.resourceLabel }}
            <span class="rl-muted">{{ d.available ? 'disponible' : 'indisponible' }}</span>
            <button mat-button type="button" (click)="remove(d)">
              Retirer<span class="sr-only"> {{ d.name }}</span>
            </button>
          </li>
        }
      </ul>
    } @else {
      <p class="rl-muted">Aucune destination.</p>
    }
    @if (usable().length > 0) {
      <form [formGroup]="form" (submit)="add($event)" aria-label="Ajouter une destination">
        <mat-form-field appearance="outline">
          <mat-label>Nom de la destination</mat-label>
          <input matInput formControlName="name" maxlength="120" />
        </mat-form-field>
        <div class="row">
          <div class="field">
            <label for="dest-agent">Agent</label>
            <select
              id="dest-agent"
              formControlName="agentId"
              (change)="form.controls.resourceId.setValue('')"
            >
              <option value="">Choisir…</option>
              @for (a of usable(); track a.id) {
                <option [value]="a.id">{{ a.name }}</option>
              }
            </select>
          </div>
          <div class="field">
            <label for="dest-resource">Répertoire d’archives</label>
            <select id="dest-resource" formControlName="resourceId">
              <option value="">Choisir…</option>
              @for (r of resources(); track r.id) {
                <option [value]="r.id">{{ r.label }}</option>
              }
            </select>
          </div>
        </div>
        <div class="actions">
          <button mat-flat-button type="submit" [disabled]="busy() || form.invalid">
            Ajouter la destination
          </button>
        </div>
      </form>
    }
  `,
})
export class DestinationsSection {
  private readonly api = inject(RecipesApi);
  private readonly agentsApi = inject(AgentsApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly destinations = signal<DestinationView[]>([]);
  protected readonly agents = signal<AgentView[]>([]);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    agentId: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    resourceId: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });

  constructor() {
    void this.load();
  }

  protected usable = () =>
    this.agents().filter(
      (a) =>
        a.status !== 'revoked' &&
        a.status !== 'pending' &&
        a.resources.some((r) => r.kind === 'archives'),
    );
  protected resources = () =>
    (this.agents().find((a) => a.id === this.form.controls.agentId.value)?.resources ?? []).filter(
      (r) => r.kind === 'archives',
    );

  private async load(): Promise<void> {
    try {
      const [destinations, agents] = await Promise.all([
        this.api.destinations(),
        this.agentsApi.agents(),
      ]);
      this.destinations.set(destinations);
      this.agents.set(agents);
      this.error.set('');
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected async add(event: Event): Promise<void> {
    event.preventDefault();
    if (this.form.invalid) return;
    const v = this.form.getRawValue();
    this.busy.set(true);
    try {
      await this.api.createDestination({ ...v, name: v.name.trim() });
      this.form.reset();
      await this.load();
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove(d: DestinationView): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Retirer la destination',
      message: `« ${d.name} » ne sera plus proposée aux recettes. Les fichiers du serveur ne sont pas touchés.`,
      confirmLabel: 'Retirer',
    });
    if (!ok) return;
    try {
      await this.api.deleteDestination(d.id);
      await this.load();
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
