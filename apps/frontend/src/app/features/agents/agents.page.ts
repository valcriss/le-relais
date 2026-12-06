import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { AgentResourceView, AgentView, EnrollmentCreated } from '@relais/contracts';
import { AgentsApi } from '../../core/agents-api';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { CalloutComponent, PageHeaderComponent, StatusBadgeComponent } from '../../design-system';
import { DestinationsSection } from '../recipes/destinations-section';
import { formatSize } from '../folders/documents-section';
import { AGENT_STATUS_KIND, AGENT_STATUS_LABEL } from '../sources/status';

const DATE = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

/** Agents techniques : enrôlement (jeton affiché une seule fois), état, ressources déclarées, révocation. */
@Component({
  selector: 'rl-agents-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CalloutComponent,
    PageHeaderComponent,
    StatusBadgeComponent,
    DestinationsSection,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header
      title="Agents"
      subtitle="Agents techniques installés sur vos serveurs : lecture seule, politique locale, connexion sortante."
    />
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }

    @if (created(); as c) {
      <rl-callout kind="warning" title="Jeton d’enrôlement. ">
        Ce jeton n’est affiché qu’une seule fois et expire le {{ date(c.expiresAt) }}.
        Transmettez-le à l’agent par un fichier (<code>RELAIS_AGENT_TOKEN_FILE</code>), jamais en
        argument de commande.
      </rl-callout>
      <dl>
        <dt>Jeton</dt>
        <dd>
          <code id="enroll-token">{{ c.token }}</code>
        </dd>
        <dt>URL de la console pour les agents</dt>
        <dd>
          <code id="enroll-url">{{ c.consoleUrl }}</code>
        </dd>
        <dt>Empreinte SHA-256 de l’autorité</dt>
        <dd>
          <code id="enroll-ca">{{ c.caSha256 }}</code>
        </dd>
      </dl>
      <div class="actions">
        <button mat-stroked-button type="button" (click)="created.set(null)">
          J’ai noté ces informations
        </button>
      </div>
    }

    <h2>Enrôler un agent</h2>
    <form (submit)="enroll($event)" aria-label="Enrôler un agent">
      <mat-form-field appearance="outline">
        <mat-label>Nom de l’agent</mat-label>
        <input matInput [formControl]="name" maxlength="100" />
        <mat-hint>Par exemple le nom du serveur.</mat-hint>
      </mat-form-field>
      <div class="actions">
        <button mat-flat-button type="submit" [disabled]="busy() || name.invalid">
          Créer un jeton d’enrôlement
        </button>
      </div>
    </form>

    <h2>Agents enregistrés</h2>
    @if (agents().length === 0) {
      <p class="rl-muted">Aucun agent.</p>
    } @else {
      <table class="rl-table">
        <caption class="sr-only">
          Agents enregistrés
        </caption>
        <thead>
          <tr>
            <th scope="col">Nom</th>
            <th scope="col">État</th>
            <th scope="col">Version</th>
            <th scope="col">Dernière activité</th>
            <th scope="col">Ressources</th>
            <th scope="col"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          @for (a of agents(); track a.id) {
            <tr>
              <td>{{ a.name }}</td>
              <td>
                <rl-status-badge [kind]="kind(a)">{{ label(a) }}</rl-status-badge>
                @if (!a.compatible && a.version) {
                  <br /><span class="rl-muted">Version incompatible avec la console.</span>
                }
              </td>
              <td>{{ a.version ?? '—' }}</td>
              <td>{{ a.lastSeenAt ? date(a.lastSeenAt) : 'jamais' }}</td>
              <td>
                @for (r of a.resources; track r.id) {
                  <div>
                    {{ r.label }}
                    <span class="rl-muted">({{ kindLabel(r) }})</span>
                    <span class="rl-muted">
                      {{ r.available ? 'disponible' : 'indisponible'
                      }}{{ r.freeBytes === null ? '' : ', ' + size(r.freeBytes) + ' libres' }}
                    </span>
                  </div>
                } @empty {
                  —
                }
              </td>
              <td>
                @if (a.status !== 'revoked') {
                  <button mat-button type="button" (click)="revoke(a)">
                    Révoquer<span class="sr-only"> {{ a.name }}</span>
                  </button>
                }
                <button mat-button type="button" (click)="remove(a)">
                  Supprimer<span class="sr-only"> {{ a.name }}</span>
                </button>
              </td>
            </tr>
          }
        </tbody>
      </table>
    }
    <rl-destinations-section />
  `,
})
export class AgentsPage implements OnInit {
  private readonly api = inject(AgentsApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly agents = signal<AgentView[]>([]);
  protected readonly created = signal<EnrollmentCreated | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly name = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required],
  });

  ngOnInit(): void {
    void this.load();
  }

  protected kind = (a: AgentView) => AGENT_STATUS_KIND[a.status];
  protected label = (a: AgentView) => AGENT_STATUS_LABEL[a.status];
  protected date = (iso: string) => DATE.format(new Date(iso));
  protected size = formatSize;
  protected kindLabel = (r: AgentResourceView) =>
    r.kind === 'files'
      ? 'fichiers'
      : r.kind === 'archives'
        ? 'destination de sauvegarde'
        : r.disruptive
          ? 'commande perturbante'
          : 'commande';

  private async load(): Promise<void> {
    try {
      this.agents.set(await this.api.agents());
      this.error.set('');
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected async enroll(event: Event): Promise<void> {
    event.preventDefault();
    if (this.name.invalid) return;
    this.busy.set(true);
    try {
      const c = await this.dialogs.withReauth(() =>
        this.api.createEnrollment(this.name.value.trim()),
      );
      if (!c) return;
      this.created.set(c);
      this.name.reset();
      this.error.set('');
      await this.load();
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async revoke(a: AgentView): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Révoquer l’agent',
      message: `« ${a.name} » ne pourra plus se connecter ; ses sources deviendront indisponibles. Pour le réactiver, il faudra l’enrôler à nouveau.`,
      confirmLabel: 'Révoquer',
    });
    if (!ok) return;
    await this.act(() => this.api.revoke(a.id));
  }

  protected async remove(a: AgentView): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Supprimer l’agent',
      message: `« ${a.name} » et les sources de fichiers qui en dépendent seront supprimés.`,
      confirmLabel: 'Supprimer',
    });
    if (!ok) return;
    await this.act(() => this.api.deleteAgent(a.id));
  }

  private async act(action: () => Promise<unknown>): Promise<void> {
    try {
      if ((await this.dialogs.withReauth(async () => (await action(), true))) === undefined) return;
      await this.load();
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }
}
