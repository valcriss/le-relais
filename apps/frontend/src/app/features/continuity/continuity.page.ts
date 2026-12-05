import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { ContinuityStatus } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { ContinuityApi } from '../../core/continuity-api';
import { Dialogs } from '../../core/dialogs';
import {
  CalloutComponent,
  IconComponent,
  PageHeaderComponent,
  StatusBadgeComponent,
} from '../../design-system';
import { STATE_KIND, STATE_LABEL, formatDate } from './labels';

type Action =
  | 'arm'
  | 'disarm'
  | 'confirm'
  | 'takeover'
  | 'startMaintenance'
  | 'endMaintenance'
  | 'unblockScheduler';

/** Plan de continuité : état, réglages N/X, armement, confirmation manuelle, maintenance et reprise de contrôle. */
@Component({
  selector: 'rl-continuity-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CalloutComponent,
    IconComponent,
    PageHeaderComponent,
    StatusBadgeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header
      title="Continuité"
      subtitle="Confirmations de présence, relances et activation du plan"
    />

    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (notice()) {
      <p role="status">{{ notice() }}</p>
    }

    @if (status(); as s) {
      <section aria-labelledby="etat">
        <h2 id="etat">État du plan</h2>
        <p>
          <rl-status-badge [kind]="kind(s)">{{ label(s) }}</rl-status-badge>
        </p>
        <dl>
          <dt>Dernière confirmation</dt>
          <dd>{{ date(s.lastConfirmationAt, s) }}</dd>
          <dt>Prochaine échéance</dt>
          <dd>{{ s.armed ? date(s.nextDueAt, s) : 'Plan non armé' }}</dd>
          <dt>Envois en attente</dt>
          <dd>{{ s.pendingDeliveries }}</dd>
          <dt>Incidents d’envoi</dt>
          <dd>{{ s.incidents }}</dd>
        </dl>
        @if (!s.mailEnabled) {
          <rl-callout kind="danger" title="Courrier électronique indisponible. ">
            Aucun serveur SMTP n’est configuré : le plan ne peut pas être armé.
          </rl-callout>
        }
        @if (s.schedulerBlocked) {
          <rl-callout kind="warning" title="Scheduler bloqué. ">
            Aucune échéance n’est évaluée tant qu’un administrateur ne l’a pas débloqué.
          </rl-callout>
        }
        @if (s.maintenanceStartedAt) {
          <rl-callout kind="info" title="Maintenance en cours. ">
            Commencée le {{ date(s.maintenanceStartedAt, s) }} ; les échéances sont décalées à la
            fin.
          </rl-callout>
        }
        @if (s.spamCheckDue) {
          <rl-callout kind="info" title="Vérification du dossier Indésirables. ">
            Envoyez un test de délivrabilité depuis la page Notifications et vérifiez où il arrive.
          </rl-callout>
        }
        @if (s.state === 'CONTINUITY_ACTIVE') {
          <rl-callout kind="danger" title="La continuité est active. ">
            Activée le {{ date(s.activation?.activatedAt ?? null, s) }}. Reprenez le contrôle pour
            revenir à la veille.
          </rl-callout>
        }

        <div class="actions">
          @if (!s.armed) {
            <button
              mat-flat-button
              type="button"
              [disabled]="busy() || !s.mailEnabled"
              (click)="run('arm')"
            >
              <rl-icon name="power" /> Armer le plan
            </button>
          } @else {
            <button mat-stroked-button type="button" [disabled]="busy()" (click)="run('disarm')">
              Désarmer le plan
            </button>
            @if (s.state !== 'CONTINUITY_ACTIVE') {
              <button mat-flat-button type="button" [disabled]="busy()" (click)="run('confirm')">
                <rl-icon name="circle-check" /> Confirmer ma présence
              </button>
            }
          }
          @if (s.state === 'CONTINUITY_ACTIVE') {
            <button mat-flat-button type="button" [disabled]="busy()" (click)="takeover()">
              Reprendre le contrôle
            </button>
          }
          @if (s.maintenanceStartedAt) {
            <button
              mat-stroked-button
              type="button"
              [disabled]="busy()"
              (click)="run('endMaintenance')"
            >
              Terminer la maintenance
            </button>
          } @else if (s.armed && s.state !== 'CONTINUITY_ACTIVE') {
            <button
              mat-stroked-button
              type="button"
              [disabled]="busy()"
              (click)="run('startMaintenance')"
            >
              Démarrer une maintenance
            </button>
          }
          @if (s.schedulerBlocked) {
            <button
              mat-stroked-button
              type="button"
              [disabled]="busy()"
              (click)="run('unblockScheduler')"
            >
              Débloquer le scheduler
            </button>
          }
        </div>
      </section>

      <section aria-labelledby="reglages">
        <h2 id="reglages">Réglages</h2>
        <form [formGroup]="form" (submit)="save($event)">
          <mat-form-field appearance="outline">
            <mat-label>N : jours sans confirmation avant la demande</mat-label>
            <input matInput type="number" formControlName="nDays" min="1" max="365" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>X : jours entre deux relances</mat-label>
            <input matInput type="number" formControlName="xDays" min="1" max="90" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Heure d’envoi (0 à 23)</mat-label>
            <input matInput type="number" formControlName="sendHour" min="0" max="23" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Fuseau horaire</mat-label>
            <input matInput formControlName="timeZone" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Test de délivrabilité tous les (jours)</mat-label>
            <input matInput type="number" formControlName="testEveryDays" min="1" max="365" />
          </mat-form-field>
          <div class="actions">
            <button mat-flat-button type="submit" [disabled]="busy()">
              Enregistrer les réglages
            </button>
          </div>
        </form>
      </section>
    }
  `,
})
export class ContinuityPage implements OnInit {
  private readonly api = inject(ContinuityApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly status = signal<ContinuityStatus | null>(null);
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly busy = signal(false);
  protected readonly form = new FormGroup({
    nDays: new FormControl(30, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(365)],
    }),
    xDays: new FormControl(7, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(90)],
    }),
    sendHour: new FormControl(9, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(0), Validators.max(23)],
    }),
    timeZone: new FormControl('Europe/Paris', {
      nonNullable: true,
      validators: [Validators.required],
    }),
    testEveryDays: new FormControl(30, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(365)],
    }),
  });

  protected readonly label = (s: ContinuityStatus) =>
    s.armed ? STATE_LABEL[s.state] : 'Plan non armé';
  protected readonly kind = (s: ContinuityStatus) => (s.armed ? STATE_KIND[s.state] : 'neutral');
  protected readonly date = (iso: string | null, s: ContinuityStatus) =>
    formatDate(iso, s.timeZone);

  async ngOnInit(): Promise<void> {
    try {
      this.apply(await this.api.status());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  private apply(s: ContinuityStatus): void {
    this.status.set(s);
    this.form.setValue({
      nDays: s.nDays,
      xDays: s.xDays,
      sendHour: s.sendHour,
      timeZone: s.timeZone,
      testEveryDays: s.testEveryDays,
    });
  }

  /** Actions sensibles : le serveur exige une réauthentification récente (rejouée une seule fois). */
  private async act(run: () => Promise<ContinuityStatus>, done: string): Promise<void> {
    this.error.set('');
    this.notice.set('');
    this.busy.set(true);
    try {
      const s = await this.dialogs.withReauth(run);
      if (s) {
        this.apply(s);
        this.notice.set(done);
      }
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected run(action: Exclude<Action, 'takeover'>): Promise<void> {
    const messages: Record<Exclude<Action, 'takeover'>, string> = {
      arm: 'Le plan est armé.',
      disarm: 'Le plan est désarmé.',
      confirm: 'Présence confirmée : le cycle repart de zéro.',
      startMaintenance: 'Maintenance démarrée.',
      endMaintenance: 'Maintenance terminée : les échéances ont été décalées.',
      unblockScheduler: 'Le scheduler est débloqué.',
    };
    return this.act(() => this.api[action](), messages[action]);
  }

  protected async takeover(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Reprendre le contrôle',
      message:
        'Le plan repasse en veille, les accès des personnes de confiance ouverts par l’activation sont révoqués et elles en sont informées.',
      confirmLabel: 'Reprendre le contrôle',
    });
    if (ok) await this.act(() => this.api.takeover(), 'Contrôle repris : le plan est en veille.');
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    if (this.form.invalid) {
      this.error.set('Vérifiez les valeurs : N de 1 à 365, X de 1 à 90, heure de 0 à 23.');
      return;
    }
    await this.act(() => this.api.saveSettings(this.form.getRawValue()), 'Réglages enregistrés.');
  }
}
