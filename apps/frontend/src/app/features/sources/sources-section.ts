import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import type { AgentView, FileSourceView } from '@relais/contracts';
import { AgentsApi } from '../../core/agents-api';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { StatusBadgeComponent } from '../../design-system';
import { SourceBrowser } from './source-browser';
import { AGENT_STATUS_KIND, AGENT_STATUS_LABEL } from './status';

/** Sources de fichiers d'un dossier : ressource d'un agent (lecture seule), parcours et galerie (admin). */
@Component({
  selector: 'rl-sources-section',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    SourceBrowser,
    StatusBadgeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <h2 id="sources">Fichiers distants</h2>
    <p class="rl-muted">
      Dossiers de vos serveurs exposés en lecture seule par un agent. La console n’y écrit jamais et
      ne conserve aucun fichier.
    </p>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (sources().length > 0) {
      <table class="rl-table">
        <caption class="sr-only">
          Sources de fichiers de ce dossier
        </caption>
        <thead>
          <tr>
            <th scope="col">Nom</th>
            <th scope="col">Agent et ressource</th>
            <th scope="col">État</th>
            <th scope="col"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          @for (s of sources(); track s.id) {
            <tr>
              <td>{{ s.name }}</td>
              <td>
                {{ s.agentName }} · {{ s.resourceLabel }}
                @if (s.subPath) {
                  <span class="rl-muted"> / {{ s.subPath }}</span>
                }
              </td>
              <td>
                <rl-status-badge [kind]="kind(s)">{{ label(s) }}</rl-status-badge>
              </td>
              <td>
                <button
                  mat-button
                  type="button"
                  (click)="open(s)"
                  [attr.aria-pressed]="selected()?.id === s.id"
                >
                  Parcourir<span class="sr-only"> {{ s.name }}</span>
                </button>
                <button mat-button type="button" (click)="remove(s)">
                  Retirer<span class="sr-only"> {{ s.name }}</span>
                </button>
              </td>
            </tr>
          }
        </tbody>
      </table>
    } @else {
      <p class="rl-muted">Aucune source de fichiers.</p>
    }

    @if (selected(); as s) {
      <h3>{{ s.name }}</h3>
      <rl-source-browser [source]="s" [api]="api" />
    }

    <h3>Ajouter une source</h3>
    @if (usable().length === 0) {
      <p class="rl-muted">
        Aucun agent actif ne déclare de ressource. <a routerLink="/agents">Enrôler un agent</a>.
      </p>
    } @else {
      <form [formGroup]="form" (submit)="add($event)" aria-label="Ajouter une source de fichiers">
        <mat-form-field appearance="outline">
          <mat-label>Nom affiché</mat-label>
          <input matInput formControlName="name" maxlength="100" />
        </mat-form-field>
        <div class="row">
          <div class="field">
            <label for="source-agent">Agent</label>
            <select
              id="source-agent"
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
            <label for="source-resource">Ressource</label>
            <select id="source-resource" formControlName="resourceId">
              <option value="">Choisir…</option>
              @for (r of resources(); track r.id) {
                <option [value]="r.id">{{ r.label }}</option>
              }
            </select>
          </div>
        </div>
        <mat-form-field appearance="outline">
          <mat-label>Sous-dossier (facultatif)</mat-label>
          <input matInput formControlName="subPath" maxlength="1024" />
          <mat-hint>Chemin relatif à la ressource ; jamais de chemin absolu.</mat-hint>
        </mat-form-field>
        <div class="actions">
          <button mat-flat-button type="submit" [disabled]="busy() || form.invalid">Ajouter</button>
        </div>
      </form>
    }
  `,
})
export class SourcesSection {
  readonly folderId = input.required<string>();
  protected readonly api = inject(AgentsApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly sources = signal<FileSourceView[]>([]);
  protected readonly agents = signal<AgentView[]>([]);
  protected readonly selected = signal<FileSourceView | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    agentId: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    resourceId: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    subPath: new FormControl('', { nonNullable: true }),
  });

  constructor() {
    effect(() => {
      void this.load(this.folderId());
    });
  }

  protected usable = () =>
    this.agents().filter(
      (a) => a.status !== 'revoked' && a.status !== 'pending' && a.resources.length > 0,
    );
  protected resources = () =>
    this.agents().find((a) => a.id === this.form.controls.agentId.value)?.resources ?? [];
  protected kind = (s: FileSourceView) => AGENT_STATUS_KIND[s.agentStatus];
  protected label = (s: FileSourceView) => AGENT_STATUS_LABEL[s.agentStatus];

  private async load(folderId: string): Promise<void> {
    try {
      const [sources, agents] = await Promise.all([this.api.sources(folderId), this.api.agents()]);
      this.sources.set(sources);
      this.agents.set(agents);
      this.error.set('');
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected open(s: FileSourceView): void {
    this.selected.set(this.selected()?.id === s.id ? null : s);
  }

  protected async add(event: Event): Promise<void> {
    event.preventDefault();
    if (this.form.invalid) return;
    const v = this.form.getRawValue();
    this.busy.set(true);
    try {
      await this.api.createSource(this.folderId(), {
        name: v.name.trim(),
        agentId: v.agentId,
        resourceId: v.resourceId,
        ...(v.subPath.trim() ? { subPath: v.subPath.trim() } : {}),
      });
      this.form.reset();
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove(s: FileSourceView): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Retirer la source',
      message: `« ${s.name} » ne sera plus accessible depuis ce dossier. Les fichiers du serveur ne sont pas touchés.`,
      confirmLabel: 'Retirer',
    });
    if (!ok) return;
    try {
      await this.api.deleteSource(s.id);
      if (this.selected()?.id === s.id) this.selected.set(null);
      await this.load(this.folderId());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
