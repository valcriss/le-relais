import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { BackupView, HealthLevel, SystemStatus } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { SystemApi } from '../../core/system-api';
import { CalloutComponent, PageHeaderComponent, StatusBadgeComponent } from '../../design-system';
import type { StatusKind } from '../../design-system';
import { formatBytes } from '../recipes/archives-section';

const LEVEL_KIND: Record<HealthLevel, StatusKind> = {
  ok: 'success',
  unknown: 'neutral',
  warning: 'warning',
  critical: 'danger',
};
const LEVEL_LABEL: Record<HealthLevel, string> = {
  ok: 'Conforme',
  unknown: 'Inconnu',
  warning: 'Attention',
  critical: 'Critique',
};
const KIND_LABEL: Record<BackupView['kind'], string> = {
  manual: 'Manuelle',
  auto: 'Automatique',
  'pre-migration': 'Avant migration',
  'pre-restore': 'Avant restauration',
};
const DATE = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

/** Santé de la console, maintenance, mode sécurisé après restauration et sauvegardes locales chiffrées. */
@Component({
  selector: 'rl-system-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CalloutComponent,
    PageHeaderComponent,
    StatusBadgeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header
      title="Système"
      subtitle="Santé de la console, maintenance et sauvegardes chiffrées. Aucune commande n’est exécutée à distance."
    />
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }

    @if (status(); as s) {
      @if (s.safeModeAt) {
        <rl-callout kind="danger" title="Mode sécurisé après restauration. ">
          Référents, agents, partages, recettes et e-mails restent bloqués. Vérifiez les données
          restaurées puis validez la reprise : les échéances sont alors décalées de la durée de
          l’arrêt.
        </rl-callout>
        <button mat-flat-button type="button" (click)="release()">Valider la reprise</button>
      } @else if (s.maintenanceAt) {
        <rl-callout kind="warning" title="Maintenance en cours. ">
          Référents, nouvelles recettes, scheduler et e-mails sont suspendus. Les agents terminent
          leurs opérations en cours.
        </rl-callout>
        <button mat-flat-button type="button" (click)="endMaintenance()">
          Terminer la maintenance
        </button>
      } @else {
        <button mat-stroked-button type="button" (click)="startMaintenance()">
          Démarrer la maintenance
        </button>
      }

      <h2>Santé</h2>
      <table class="rl-table">
        <caption class="sr-only">
          Constats de supervision
        </caption>
        <thead>
          <tr>
            <th scope="col">Contrôle</th>
            <th scope="col">État</th>
            <th scope="col">Détail</th>
          </tr>
        </thead>
        <tbody>
          @for (c of s.checks; track c.id) {
            <tr>
              <th scope="row">{{ c.label }}</th>
              <td>
                <rl-status-badge [kind]="levelKind(c.level)">{{
                  levelLabel(c.level)
                }}</rl-status-badge>
              </td>
              <td>{{ c.detail }}</td>
            </tr>
          }
        </tbody>
      </table>

      <h2 id="sauvegardes">Sauvegardes</h2>
      <p class="rl-muted">
        Archive locale chiffrée (AES-256-GCM) : base, documents internes et manifeste. La clé de
        sauvegarde et la clé principale ne sont jamais dans la sauvegarde ; conservez-les hors de ce
        serveur, avec une copie du fichier.
      </p>
      <div class="actions">
        <button mat-flat-button type="button" [disabled]="busy()" (click)="create()">
          Créer une sauvegarde
        </button>
        <button mat-button type="button" (click)="showKey()">Afficher la clé de sauvegarde</button>
      </div>
      @if (key()) {
        <p role="status" class="rl-note">
          Clé de sauvegarde (à conserver hors de la console) :
          <code id="backup-key">{{ key() }}</code>
          <button mat-button type="button" (click)="key.set('')">Masquer la clé</button>
        </p>
      }

      @if (backups().length > 0) {
        <table class="rl-table">
          <caption class="sr-only">
            Sauvegardes disponibles
          </caption>
          <thead>
            <tr>
              <th scope="col">Sauvegarde</th>
              <th scope="col">Taille</th>
              <th scope="col"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (b of backups(); track b.name) {
              <tr>
                <td>
                  {{ b.name }}<br />
                  <span class="rl-muted">{{ kindLabel(b.kind) }} · {{ date(b.createdAt) }}</span>
                  @if (b.protected) {
                    <rl-status-badge kind="success">Protégée</rl-status-badge>
                  }
                  @if (b.verifyOk === true) {
                    <rl-status-badge kind="success">Vérifiée</rl-status-badge>
                  } @else if (b.verifyOk === false) {
                    <rl-status-badge kind="danger">Échec de vérification</rl-status-badge>
                  }
                </td>
                <td>{{ size(b.bytes) }}</td>
                <td>
                  <button mat-button type="button" (click)="verify(b)">
                    Vérifier<span class="sr-only"> {{ b.name }}</span>
                  </button>
                  <button mat-button type="button" (click)="download(b)">
                    Télécharger<span class="sr-only"> {{ b.name }}</span>
                  </button>
                  <button
                    mat-button
                    type="button"
                    (click)="protect(b)"
                    [attr.aria-pressed]="b.protected"
                  >
                    {{ b.protected ? 'Retirer la protection' : 'Protéger'
                    }}<span class="sr-only"> {{ b.name }}</span>
                  </button>
                  <button mat-button type="button" (click)="remove(b)">
                    Supprimer<span class="sr-only"> {{ b.name }}</span>
                  </button>
                </td>
              </tr>
            }
          </tbody>
        </table>
      } @else {
        <p class="rl-muted">Aucune sauvegarde.</p>
      }

      <h3>Sauvegarde automatique et rétention</h3>
      <form [formGroup]="form" (submit)="saveSettings($event)" aria-label="Sauvegarde automatique">
        <label class="rl-check">
          <input type="checkbox" formControlName="autoBackup" /> Activer la sauvegarde automatique
        </label>
        <div class="row">
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Toutes les (heures)</mat-label>
            <input matInput type="number" min="1" max="720" formControlName="autoEveryHours" />
          </mat-form-field>
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Quotidiennes conservées</mat-label>
            <input matInput type="number" min="0" max="365" formControlName="keepDaily" />
          </mat-form-field>
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Hebdomadaires conservées</mat-label>
            <input matInput type="number" min="0" max="104" formControlName="keepWeekly" />
          </mat-form-field>
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Mensuelles conservées</mat-label>
            <input matInput type="number" min="0" max="120" formControlName="keepMonthly" />
          </mat-form-field>
        </div>
        <div class="actions">
          <button mat-flat-button type="submit" [disabled]="busy() || form.invalid">
            Enregistrer
          </button>
        </div>
      </form>
      @if (saved()) {
        <p role="status" class="rl-note">Réglages enregistrés.</p>
      }

      <h2>Restauration</h2>
      <rl-callout kind="info" title="Hors de la console. ">
        La restauration se fait console arrêtée, en ligne de commande sur le serveur, avec la clé
        principale d’origine :
        <code>relais backup restore &lt;fichier.rlb&gt; --key-file &lt;clé&gt; --dry-run</code>
        puis <code>--yes</code>. La console redémarre en mode sécurisé.
      </rl-callout>
    }
  `,
})
export class SystemPage implements OnInit {
  private readonly api = inject(SystemApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly status = signal<SystemStatus | null>(null);
  protected readonly backups = signal<BackupView[]>([]);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly saved = signal(false);
  protected readonly key = signal('');
  protected readonly form = new FormGroup({
    autoBackup: new FormControl(false, { nonNullable: true }),
    autoEveryHours: new FormControl(24, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(720)],
    }),
    keepDaily: new FormControl(7, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(0), Validators.max(365)],
    }),
    keepWeekly: new FormControl(4, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(0), Validators.max(104)],
    }),
    keepMonthly: new FormControl(6, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(0), Validators.max(120)],
    }),
  });

  protected size = formatBytes;
  protected levelKind = (l: HealthLevel) => LEVEL_KIND[l];
  protected levelLabel = (l: HealthLevel) => LEVEL_LABEL[l];
  protected kindLabel = (k: BackupView['kind']) => KIND_LABEL[k];
  protected date = (iso: string) => DATE.format(new Date(iso));

  ngOnInit(): Promise<void> {
    return this.load(true);
  }

  private async load(withSettings = false): Promise<void> {
    try {
      const [status, backups] = await Promise.all([this.api.status(), this.api.backups()]);
      this.status.set(status);
      this.backups.set(backups);
      if (withSettings) this.form.setValue(status.backups.settings);
      this.error.set('');
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  private async guarded(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected startMaintenance(): Promise<void> {
    return this.guarded(async () => {
      if (await this.dialogs.withReauth(async () => (await this.api.startMaintenance(), true)))
        await this.load();
    });
  }

  protected endMaintenance(): Promise<void> {
    return this.guarded(async () => {
      await this.api.endMaintenance();
      await this.load();
    });
  }

  protected async release(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Valider la reprise',
      message:
        'Les référents, agents, partages, recettes et e-mails reprendront. Les échéances sont décalées de la durée de l’arrêt.',
      confirmLabel: 'Valider la reprise',
    });
    if (!ok) return;
    await this.guarded(async () => {
      if (await this.dialogs.withReauth(async () => (await this.api.releaseSafeMode(), true)))
        await this.load();
    });
  }

  protected async create(): Promise<void> {
    this.busy.set(true);
    await this.guarded(async () => {
      if (await this.dialogs.withReauth(() => this.api.createBackup())) await this.load();
    });
    this.busy.set(false);
  }

  protected showKey(): Promise<void> {
    return this.guarded(async () => {
      const k = await this.dialogs.withReauth(() => this.api.key());
      if (k) this.key.set(k.key);
    });
  }

  protected verify(b: BackupView): Promise<void> {
    return this.guarded(async () => {
      await this.api.verifyBackup(b.name);
      await this.load();
    });
  }

  protected protect(b: BackupView): Promise<void> {
    return this.guarded(async () => {
      await this.api.setProtected(b.name, !b.protected);
      await this.load();
    });
  }

  /** Sonde d'un octet (ré-authentification au besoin), puis téléchargement par le navigateur. */
  protected download(b: BackupView): Promise<void> {
    return this.guarded(async () => {
      const ok = await this.dialogs.withReauth(async () => {
        await this.api.probeDownload(b.name);
        return true;
      });
      if (!ok) return;
      const link = document.createElement('a');
      link.href = this.api.downloadUrl(b.name);
      link.rel = 'noopener';
      link.click();
    });
  }

  protected async remove(b: BackupView): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Supprimer la sauvegarde',
      message: `« ${b.name} » sera supprimée de ce serveur. Cette action est définitive.`,
      confirmLabel: 'Supprimer',
    });
    if (!ok) return;
    await this.guarded(async () => {
      if (await this.dialogs.withReauth(async () => (await this.api.deleteBackup(b.name), true)))
        await this.load();
    });
  }

  protected async saveSettings(event: Event): Promise<void> {
    event.preventDefault();
    if (this.form.invalid) return;
    this.busy.set(true);
    this.saved.set(false);
    await this.guarded(async () => {
      await this.api.saveSettings(this.form.getRawValue());
      this.saved.set(true);
      await this.load();
    });
    this.busy.set(false);
  }
}
