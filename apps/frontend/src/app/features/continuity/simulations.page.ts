import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { SimulationSummary, SimulationView } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { ContinuityApi } from '../../core/continuity-api';
import { Dialogs } from '../../core/dialogs';
import {
  CalloutComponent,
  EmptyStateComponent,
  IconComponent,
  PageHeaderComponent,
  StatusBadgeComponent,
} from '../../design-system';
import { DELIVERY_LABEL, STATE_KIND, STATE_LABEL, TEMPLATE_LABEL, formatDate } from './labels';

/** Simulations : cycle complet rejoué avec une horloge virtuelle, uniquement vers les adresses de test. */
@Component({
  selector: 'rl-simulations-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CalloutComponent,
    EmptyStateComponent,
    IconComponent,
    PageHeaderComponent,
    StatusBadgeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header
      title="Simulations"
      subtitle="Rejouer le plan sans effet réel : aucun destinataire réel, aucun accès référent"
    />
    <rl-callout kind="info" title="Isolation. ">
      Les messages de simulation partent uniquement vers vos adresses de test vérifiées, préfixés «
      [SIMULATION] ». Le plan réel n’est jamais modifié.
    </rl-callout>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }

    <section aria-labelledby="nouvelle">
      <h2 id="nouvelle">Nouvelle simulation</h2>
      <form [formGroup]="form" (submit)="create($event)" class="row">
        <mat-form-field appearance="outline">
          <mat-label>N : jours avant la demande</mat-label>
          <input matInput type="number" formControlName="nDays" min="1" max="365" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>X : jours entre relances</mat-label>
          <input matInput type="number" formControlName="xDays" min="1" max="90" />
        </mat-form-field>
        <button mat-flat-button type="submit" [disabled]="busy()">
          <rl-icon name="plus" /> Lancer
        </button>
      </form>
    </section>

    <section aria-labelledby="liste">
      <h2 id="liste">Simulations</h2>
      @if (loaded() && list().length === 0) {
        <rl-empty-state
          icon="activity"
          title="Aucune simulation"
          message="Ajoutez d’abord une adresse de test vérifiée, puis lancez une simulation."
        />
      } @else {
        <ul class="tree">
          @for (s of list(); track s.id) {
            <li>
              <button mat-button type="button" (click)="open(s.id)">
                {{ date(s.createdAt) }} — {{ statusLabel(s) }}
              </button>
            </li>
          }
        </ul>
      }
    </section>

    @if (sim(); as s) {
      <section aria-labelledby="detail">
        <h2 id="detail">Simulation en cours</h2>
        <p>
          <rl-status-badge [kind]="kind(s)">{{ stateLabel(s) }}</rl-status-badge>
        </p>
        <dl>
          <dt>Date virtuelle</dt>
          <dd>{{ date(s.virtualNow) }}</dd>
          <dt>Prochaine échéance virtuelle</dt>
          <dd>{{ date(s.nextDueAt) }}</dd>
          <dt>Destinataires autorisés</dt>
          <dd>{{ s.allowlist.join(', ') }}</dd>
        </dl>
        @if (s.status === 'RUNNING') {
          <div class="actions">
            <button
              mat-flat-button
              type="button"
              [disabled]="busy()"
              (click)="advance({ toNextDeadline: true })"
            >
              Avancer jusqu’à la prochaine échéance
            </button>
            <button
              mat-stroked-button
              type="button"
              [disabled]="busy()"
              (click)="advance({ days: 1 })"
            >
              Avancer d’un jour
            </button>
            <button mat-stroked-button type="button" [disabled]="busy()" (click)="confirm()">
              Simuler ma confirmation
            </button>
            <button mat-button type="button" [disabled]="busy()" (click)="cancel()">
              Annuler la simulation
            </button>
          </div>
        }
        <h3>Journal</h3>
        @if (s.events.length === 0) {
          <p>Aucun événement.</p>
        } @else {
          <ol>
            @for (e of s.events; track $index) {
              <li>{{ date(e.virtualAt) }} — {{ e.detail }}</li>
            }
          </ol>
        }
        <h3>Messages</h3>
        @if (s.deliveries.length === 0) {
          <p>Aucun message envoyé.</p>
        } @else {
          <table class="rl-table">
            <caption class="sr-only">
              Messages de la simulation
            </caption>
            <thead>
              <tr>
                <th scope="col">Message</th>
                <th scope="col">Destinataire prévu</th>
                <th scope="col">Reçu par</th>
                <th scope="col">État</th>
              </tr>
            </thead>
            <tbody>
              @for (d of s.deliveries; track d.id) {
                <tr>
                  <td>{{ templateLabel(d.template) }}</td>
                  <td>{{ d.intended }}</td>
                  <td>{{ d.used ?? '—' }}</td>
                  <td>{{ deliveryLabel(d.status) }}</td>
                </tr>
              }
            </tbody>
          </table>
        }
      </section>
    }
  `,
})
export class SimulationsPage implements OnInit {
  private readonly api = inject(ContinuityApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly list = signal<SimulationSummary[]>([]);
  protected readonly loaded = signal(false);
  protected readonly sim = signal<SimulationView | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly form = new FormGroup({
    nDays: new FormControl(5, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(365)],
    }),
    xDays: new FormControl(2, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(90)],
    }),
  });

  protected readonly date = (iso: string | null) => formatDate(iso);
  protected readonly templateLabel = (k: string) => TEMPLATE_LABEL[k] ?? k;
  protected readonly deliveryLabel = (s: string) => DELIVERY_LABEL[s] ?? s;
  protected readonly stateLabel = (s: { state: keyof typeof STATE_LABEL }) => STATE_LABEL[s.state];
  protected readonly kind = (s: { state: keyof typeof STATE_KIND }) => STATE_KIND[s.state];
  protected readonly statusLabel = (s: SimulationSummary) =>
    s.status === 'RUNNING'
      ? STATE_LABEL[s.state]
      : s.status === 'CANCELLED'
        ? 'Annulée'
        : 'Terminée';

  async ngOnInit(): Promise<void> {
    await this.run(() => this.refresh());
  }

  private async refresh(): Promise<void> {
    this.list.set(await this.api.simulations());
    this.loaded.set(true);
  }

  private async run(work: () => Promise<void>): Promise<void> {
    this.error.set('');
    this.busy.set(true);
    try {
      await work();
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async create(event: Event): Promise<void> {
    event.preventDefault();
    if (this.form.invalid) {
      this.error.set('Vérifiez les valeurs : N de 1 à 365, X de 1 à 90.');
      return;
    }
    const { nDays, xDays } = this.form.getRawValue();
    await this.run(async () => {
      this.sim.set(await this.api.createSimulation(nDays, xDays));
      await this.refresh();
    });
  }

  protected async open(id: string): Promise<void> {
    await this.run(async () => this.sim.set(await this.api.simulation(id)));
  }

  private async act(work: (id: string) => Promise<SimulationView>): Promise<void> {
    const current = this.sim();
    if (!current) return;
    await this.run(async () => {
      this.sim.set(await work(current.id));
      await this.refresh();
    });
  }

  protected advance(body: { days?: number; toNextDeadline?: boolean }): Promise<void> {
    return this.act((id) => this.api.advanceSimulation(id, body));
  }

  protected confirm(): Promise<void> {
    return this.act((id) => this.api.confirmSimulation(id));
  }

  protected async cancel(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Annuler la simulation',
      message: 'Les messages de simulation encore en file ne seront jamais envoyés.',
      confirmLabel: 'Annuler la simulation',
    });
    if (ok) await this.act((id) => this.api.cancelSimulation(id));
  }
}
