import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type {
  DeliveryView,
  Diagnostics,
  TemplateView,
  TestAddressView,
  TestResult,
} from '@relais/contracts';
import { toProblem } from '../../core/api';
import { ContinuityApi } from '../../core/continuity-api';
import { Dialogs } from '../../core/dialogs';
import { CalloutComponent, IconComponent, PageHeaderComponent } from '../../design-system';
import { DELIVERY_LABEL, TEMPLATE_LABEL } from './labels';

const RESULTS: { value: TestResult; label: string }[] = [
  { value: 'inbox', label: 'Reçu en boîte de réception' },
  { value: 'spam', label: 'Reçu dans les indésirables' },
  { value: 'missing', label: 'Non reçu' },
];

/** Notifications : adresses de test, tests de délivrabilité, modèles de messages et diagnostic. */
@Component({
  selector: 'rl-notifications-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CalloutComponent,
    IconComponent,
    PageHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header
      title="Notifications"
      subtitle="Un envoi accepté par le serveur SMTP ne prouve pas la réception : vérifiez avec les tests"
    />
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (notice()) {
      <p role="status">{{ notice() }}</p>
    }

    <section aria-labelledby="adresses">
      <h2 id="adresses">Adresses de test</h2>
      <p>
        Seules ces adresses vérifiées reçoivent les tests et les simulations. Elles ne doivent
        correspondre à aucun destinataire réel.
      </p>
      <form (submit)="addAddress($event)" class="row">
        <mat-form-field appearance="outline">
          <mat-label>Nouvelle adresse de test</mat-label>
          <input matInput type="email" [formControl]="email" autocomplete="off" />
        </mat-form-field>
        <button mat-flat-button type="submit" [disabled]="busy()">
          <rl-icon name="plus" /> Ajouter
        </button>
      </form>
      @for (a of addresses(); track a.id) {
        <div class="row">
          <span>{{ a.email }} — {{ a.verified ? 'vérifiée' : 'à vérifier' }}</span>
          @if (!a.verified) {
            <mat-form-field appearance="outline">
              <mat-label>Code reçu par e-mail pour {{ a.email }}</mat-label>
              <input
                matInput
                inputmode="numeric"
                maxlength="6"
                autocomplete="one-time-code"
                (input)="code.set(value($event))"
              />
            </mat-form-field>
            <button mat-stroked-button type="button" [disabled]="busy()" (click)="verify(a)">
              Vérifier<span class="sr-only"> {{ a.email }}</span>
            </button>
          }
          <button mat-button type="button" [disabled]="busy()" (click)="removeAddress(a)">
            Supprimer<span class="sr-only"> {{ a.email }}</span>
          </button>
        </div>
      } @empty {
        <p>Aucune adresse de test.</p>
      }
    </section>

    <section aria-labelledby="tests">
      <h2 id="tests">Tests de délivrabilité</h2>
      <div class="actions">
        <button mat-flat-button type="button" [disabled]="busy()" (click)="runTests()">
          Envoyer les tests aux adresses de test
        </button>
      </div>
      @if (history().length === 0) {
        <p>Aucun envoi de test pour le moment.</p>
      } @else {
        <table class="rl-table">
          <caption class="sr-only">
            Historique des tests
          </caption>
          <thead>
            <tr>
              <th scope="col">Message</th>
              <th scope="col">Destinataire</th>
              <th scope="col">État</th>
              <th scope="col">Constat</th>
            </tr>
          </thead>
          <tbody>
            @for (d of history(); track d.id) {
              <tr>
                <td>{{ templateLabel(d.template) }}</td>
                <td>{{ d.recipient }}</td>
                <td>
                  {{ deliveryLabel(d.status) }}
                  @if (d.error) {
                    <br /><span>{{ d.error }}</span>
                  }
                  @if (d.status === 'DEAD' || d.status === 'FAILED') {
                    <button mat-button type="button" (click)="retry(d)">
                      Réessayer<span class="sr-only"> {{ d.recipient }}</span>
                    </button>
                  }
                </td>
                <td>
                  @if (d.status === 'ACCEPTED') {
                    <select
                      [attr.aria-label]="'Constat pour ' + d.recipient"
                      (change)="record(d, value($event))"
                    >
                      <option value="" [selected]="!d.testResult">À renseigner</option>
                      @for (r of results; track r.value) {
                        <option [value]="r.value" [selected]="d.testResult === r.value">
                          {{ r.label }}
                        </option>
                      }
                    </select>
                  } @else {
                    —
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      }
    </section>

    <section aria-labelledby="diag">
      <h2 id="diag">Diagnostic</h2>
      @if (diagnostics(); as d) {
        <ul>
          <li>Transport : {{ d.mailEnabled ? 'SMTP configuré' : 'aucun SMTP configuré' }}</li>
          @if (d.smtp) {
            <li>
              Serveur : {{ d.smtp.host }}:{{ d.smtp.port }} ({{
                d.smtp.secure ? 'TLS' : 'sans TLS implicite'
              }})
            </li>
          }
          <li>Domaine expéditeur : {{ d.fromDomain ?? 'inconnu' }}</li>
          <li>SPF : {{ d.spf ? (d.spf.found ? 'présent' : 'absent') : 'non vérifié' }}</li>
          <li>DMARC : {{ d.dmarc ? (d.dmarc.found ? 'présent' : 'absent') : 'non vérifié' }}</li>
          <li>DKIM : {{ d.dkim }}</li>
        </ul>
        <rl-callout kind="info" title="À savoir. ">{{ d.notice }}</rl-callout>
      }
    </section>

    <section aria-labelledby="modeles">
      <h2 id="modeles">Modèles de messages</h2>
      <div class="field">
        <label for="tpl">Modèle</label>
        <select id="tpl" (change)="select(value($event))">
          <option value="">Choisir un modèle</option>
          @for (t of templates(); track t.key) {
            <option [value]="t.key" [selected]="t.key === current()?.key">
              {{ templateLabel(t.key) }}{{ t.customized ? ' (personnalisé)' : '' }}
            </option>
          }
        </select>
      </div>
      @if (current(); as t) {
        <form (submit)="saveTemplate($event)">
          <p>Variables autorisées : {{ t.variables.join(', ') }}</p>
          <mat-form-field appearance="outline">
            <mat-label>Objet</mat-label>
            <input matInput [formControl]="subject" maxlength="200" />
          </mat-form-field>
          <div class="field">
            <label for="tpl-text">Texte</label>
            <textarea id="tpl-text" rows="8" [formControl]="text"></textarea>
          </div>
          <div class="field">
            <label for="tpl-html">HTML</label>
            <textarea id="tpl-html" rows="8" [formControl]="html"></textarea>
          </div>
          <div class="actions">
            <button mat-flat-button type="submit" [disabled]="busy()">Enregistrer le modèle</button>
            <button mat-stroked-button type="button" [disabled]="busy()" (click)="preview()">
              Aperçu avec des valeurs fictives
            </button>
            @if (t.customized) {
              <button mat-button type="button" [disabled]="busy()" (click)="resetTemplate()">
                Rétablir le modèle par défaut
              </button>
            }
          </div>
        </form>
        @if (previewed(); as p) {
          <h3>Aperçu</h3>
          <p>
            <strong>{{ p.subject }}</strong>
          </p>
          <pre>{{ p.text }}</pre>
        }
      }
    </section>
  `,
})
export class NotificationsPage implements OnInit {
  private readonly api = inject(ContinuityApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly results = RESULTS;
  protected readonly addresses = signal<TestAddressView[]>([]);
  protected readonly history = signal<DeliveryView[]>([]);
  protected readonly templates = signal<TemplateView[]>([]);
  protected readonly current = signal<TemplateView | null>(null);
  protected readonly diagnostics = signal<Diagnostics | null>(null);
  protected readonly previewed = signal<{ subject: string; text: string } | null>(null);
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly busy = signal(false);
  protected readonly code = signal('');
  protected readonly email = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.email],
  });
  protected readonly subject = new FormControl('', { nonNullable: true });
  protected readonly text = new FormControl('', { nonNullable: true });
  protected readonly html = new FormControl('', { nonNullable: true });

  protected readonly value = (e: Event) => (e.target as HTMLInputElement | HTMLSelectElement).value;
  protected readonly templateLabel = (k: string) => TEMPLATE_LABEL[k] ?? k;
  protected readonly deliveryLabel = (s: string) => DELIVERY_LABEL[s] ?? s;

  async ngOnInit(): Promise<void> {
    await this.guard(async () => {
      const [addresses, history, templates, diagnostics] = await Promise.all([
        this.api.testAddresses(),
        this.api.deliveries('test'),
        this.api.templates(),
        this.api.diagnostics(),
      ]);
      this.addresses.set(addresses);
      this.history.set(history);
      this.templates.set(templates);
      this.diagnostics.set(diagnostics);
    });
  }

  private async guard(work: () => Promise<void>, done = ''): Promise<void> {
    this.error.set('');
    this.notice.set('');
    this.busy.set(true);
    try {
      await work();
      if (done) this.notice.set(done);
    } catch (e) {
      this.error.set(toProblem(e).message);
    } finally {
      this.busy.set(false);
    }
  }

  protected async addAddress(event: Event): Promise<void> {
    event.preventDefault();
    if (this.email.invalid) {
      this.error.set('Saisissez une adresse e-mail valide.');
      return;
    }
    await this.guard(async () => {
      await this.api.addTestAddress(this.email.value.trim());
      this.email.reset('');
      this.addresses.set(await this.api.testAddresses());
    }, 'Un code de vérification a été envoyé à cette adresse.');
  }

  protected async verify(a: TestAddressView): Promise<void> {
    await this.guard(async () => {
      await this.api.verifyTestAddress(a.id, this.code().trim());
      this.code.set('');
      this.addresses.set(await this.api.testAddresses());
    }, 'Adresse vérifiée.');
  }

  protected async removeAddress(a: TestAddressView): Promise<void> {
    if (
      !(await this.dialogs.confirm({
        title: 'Supprimer l’adresse de test',
        message: `${a.email} ne recevra plus aucun test ni simulation.`,
        confirmLabel: 'Supprimer',
      }))
    )
      return;
    await this.guard(async () => {
      await this.api.removeTestAddress(a.id);
      this.addresses.set(await this.api.testAddresses());
    }, 'Adresse supprimée.');
  }

  protected async runTests(): Promise<void> {
    await this.guard(async () => {
      const r = await this.api.runTests('all');
      this.history.set(await this.api.deliveries('test'));
      this.notice.set(`${r.enqueued} message(s) de test en file d’envoi.`);
    });
  }

  protected async record(d: DeliveryView, result: string): Promise<void> {
    if (!result) return;
    await this.guard(async () => {
      await this.api.recordResult(d.id, result as TestResult);
      this.history.set(await this.api.deliveries('test'));
    }, 'Constat enregistré.');
  }

  protected async retry(d: DeliveryView): Promise<void> {
    await this.guard(async () => {
      await this.api.retryDelivery(d.id);
      this.history.set(await this.api.deliveries('test'));
    }, 'Nouvelle tentative programmée.');
  }

  protected select(key: string): void {
    const t = this.templates().find((x) => x.key === key) ?? null;
    this.current.set(t);
    this.previewed.set(null);
    this.subject.setValue(t?.subject ?? '');
    this.text.setValue(t?.text ?? '');
    this.html.setValue(t?.html ?? '');
  }

  protected async preview(): Promise<void> {
    const t = this.current();
    if (!t) return;
    await this.guard(async () => {
      this.previewed.set(await this.api.previewTemplate(t.key, this.body()));
    });
  }

  private body() {
    return { subject: this.subject.value, text: this.text.value, html: this.html.value };
  }

  private async reload(key: string): Promise<void> {
    this.templates.set(await this.api.templates());
    this.select(key);
  }

  protected async saveTemplate(event: Event): Promise<void> {
    event.preventDefault();
    const t = this.current();
    if (!t) return;
    await this.guard(async () => {
      const saved = await this.dialogs.withReauth(() => this.api.saveTemplate(t.key, this.body()));
      if (saved) await this.reload(t.key);
    }, 'Modèle enregistré.');
  }

  protected async resetTemplate(): Promise<void> {
    const t = this.current();
    if (!t) return;
    await this.guard(async () => {
      const reset = await this.dialogs.withReauth(() => this.api.resetTemplate(t.key));
      if (reset) await this.reload(t.key);
    }, 'Modèle par défaut rétabli.');
  }
}
