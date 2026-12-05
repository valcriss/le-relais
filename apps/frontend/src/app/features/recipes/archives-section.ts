import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { ArchiveView, CopyStatus, ShareView } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { Dialogs } from '../../core/dialogs';
import { RecipesApi } from '../../core/recipes-api';
import { StatusBadgeComponent, type StatusKind } from '../../design-system';

const COPY_LABEL: Record<CopyStatus, string> = {
  OK: 'Conforme',
  MISSING: 'Absente',
  CORRUPT: 'Corrompue',
  UNREACHABLE: 'Injoignable',
  DELETED: 'Supprimée',
};
const COPY_KIND: Record<CopyStatus, StatusKind> = {
  OK: 'success',
  MISSING: 'danger',
  CORRUPT: 'danger',
  UNREACHABLE: 'warning',
  DELETED: 'neutral',
};

const SIZE = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
export const formatBytes = (n: number): string =>
  n < 1024
    ? `${n} o`
    : n < 1024 ** 2
      ? `${SIZE.format(n / 1024)} Ko`
      : n < 1024 ** 3
        ? `${SIZE.format(n / 1024 ** 2)} Mo`
        : `${SIZE.format(n / 1024 ** 3)} Go`;

/** Archives produites par les recettes : copies, intégrité, protection, téléchargement, clé et partage. */
@Component({
  selector: 'rl-archives-section',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    StatusBadgeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <h2 id="archives">Archives</h2>
    <p class="rl-muted">
      Chaque archive est autonome (README, manifeste, empreintes SHA-256) et vérifiée après dépôt.
    </p>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (archives().length > 0) {
      <table class="rl-table">
        <caption class="sr-only">
          Archives de ce dossier
        </caption>
        <thead>
          <tr>
            <th scope="col">Archive</th>
            <th scope="col">Taille</th>
            <th scope="col">Copies</th>
            <th scope="col"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          @for (a of archives(); track a.id) {
            <tr>
              <td>
                {{ a.name }}<br />
                <span class="rl-muted">{{ a.recipeName }} · {{ date(a.createdAt) }}</span>
                @if (a.encrypted) {
                  <rl-status-badge kind="info">Chiffrée</rl-status-badge>
                }
                @if (a.protected) {
                  <rl-status-badge kind="success">Protégée</rl-status-badge>
                }
              </td>
              <td>{{ size(a.bytes) }}</td>
              <td>
                @for (c of a.copies; track c.id) {
                  <div>
                    {{ c.destinationName }}
                    <rl-status-badge [kind]="copyKind(c.status)">{{
                      copyLabel(c.status)
                    }}</rl-status-badge>
                  </div>
                }
              </td>
              <td>
                <button mat-button type="button" (click)="verify(a)">
                  Vérifier<span class="sr-only"> {{ a.name }}</span>
                </button>
                <button mat-button type="button" (click)="download(a)">
                  Télécharger<span class="sr-only"> {{ a.name }}</span>
                </button>
                @if (a.encrypted) {
                  <button mat-button type="button" (click)="showKey(a)">
                    Clé<span class="sr-only"> de {{ a.name }}</span>
                  </button>
                }
                <button
                  mat-button
                  type="button"
                  (click)="protect(a)"
                  [attr.aria-pressed]="a.protected"
                >
                  {{ a.protected ? 'Retirer la protection' : 'Protéger'
                  }}<span class="sr-only"> {{ a.name }}</span>
                </button>
                @if (a.sharingAllowed) {
                  <button mat-button type="button" (click)="openShares(a)">
                    Partager<span class="sr-only"> {{ a.name }}</span>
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
    } @else {
      <p class="rl-muted">Aucune archive.</p>
    }

    @if (key(); as k) {
      <p role="status" class="rl-note">
        Clé de « {{ k.name }} » (à conserver hors de la console) :
        <code>{{ k.value }}</code>
        <br />
        <span class="rl-muted"
          >Déchiffrement : relais-agent decrypt --key-file &lt;fichier&gt; &lt;archive.enc&gt;
          &lt;sortie&gt;</span
        >
        <button mat-button type="button" (click)="key.set(null)">Masquer la clé</button>
      </p>
    }

    @if (sharing(); as s) {
      <h3>Partage de « {{ s.name }} »</h3>
      <p class="rl-muted">
        Le lien est affiché une seule fois ; seule son empreinte est conservée. Il expire, est
        limité en téléchargements et se révoque à tout moment.
      </p>
      @if (link()) {
        <p role="status" class="rl-note">
          Lien de partage : <code>{{ link() }}</code>
        </p>
      }
      <form [formGroup]="shareForm" (submit)="createShare($event)" aria-label="Créer un lien">
        <div class="row">
          <mat-form-field appearance="outline">
            <mat-label>Validité (heures, 72 max)</mat-label>
            <input matInput type="number" min="1" max="72" formControlName="ttlHours" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Téléchargements (10 max)</mat-label>
            <input matInput type="number" min="1" max="10" formControlName="maxDownloads" />
          </mat-form-field>
        </div>
        <div class="actions">
          <button mat-flat-button type="submit" [disabled]="busy() || shareForm.invalid">
            Créer un lien
          </button>
          <button mat-button type="button" (click)="sharing.set(null)">Fermer</button>
        </div>
      </form>
      @if (shares().length > 0) {
        <ul>
          @for (l of shares(); track l.id) {
            <li>
              Expire le {{ date(l.expiresAt) }} · {{ l.downloads }}/{{ l.maxDownloads }}
              téléchargements
              @if (l.revokedAt) {
                <rl-status-badge kind="neutral">Révoqué</rl-status-badge>
              } @else {
                <button mat-button type="button" (click)="revoke(l)">Révoquer ce lien</button>
              }
            </li>
          }
        </ul>
      }
    }
  `,
})
export class ArchivesSection {
  readonly folderId = input.required<string>();
  /** Incrémenté par la page quand une exécution se termine : recharge la liste. */
  readonly refreshTick = input(0);
  private readonly api = inject(RecipesApi);
  private readonly dialogs = inject(Dialogs);
  protected readonly archives = signal<ArchiveView[]>([]);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly key = signal<{ name: string; value: string } | null>(null);
  protected readonly sharing = signal<ArchiveView | null>(null);
  protected readonly shares = signal<ShareView[]>([]);
  protected readonly link = signal('');
  protected readonly shareForm = new FormGroup({
    ttlHours: new FormControl(24, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(72)],
    }),
    maxDownloads: new FormControl(3, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(10)],
    }),
  });

  constructor() {
    effect(() => {
      this.refreshTick();
      void this.load(this.folderId());
    });
  }

  protected size = formatBytes;
  protected copyLabel = (s: CopyStatus) => COPY_LABEL[s];
  protected copyKind = (s: CopyStatus) => COPY_KIND[s];
  protected date = (iso: string) =>
    new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' }).format(
      new Date(iso),
    );

  private async load(folderId: string): Promise<void> {
    try {
      this.archives.set(await this.api.archives(folderId));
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

  protected verify(a: ArchiveView): Promise<void> {
    return this.guarded(async () => {
      await this.api.verify(a.id);
      await this.load(this.folderId());
    });
  }

  protected protect(a: ArchiveView): Promise<void> {
    return this.guarded(async () => {
      await this.api.setProtected(a.id, !a.protected);
      await this.load(this.folderId());
    });
  }

  /** Sonde d'un octet (ré-authentification au besoin), puis téléchargement par le navigateur. */
  protected download(a: ArchiveView): Promise<void> {
    return this.guarded(async () => {
      const ok = await this.dialogs.withReauth(async () => {
        await this.api.probeDownload(a.id);
        return true;
      });
      if (!ok) return;
      const link = document.createElement('a');
      link.href = this.api.downloadUrl(a.id);
      link.rel = 'noopener';
      link.click();
    });
  }

  protected showKey(a: ArchiveView): Promise<void> {
    return this.guarded(async () => {
      const k = await this.dialogs.withReauth(() => this.api.key(a.id));
      if (k) this.key.set({ name: a.name, value: k.key });
    });
  }

  protected async remove(a: ArchiveView): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Supprimer l’archive',
      message: `« ${a.name} » sera supprimée de toutes ses destinations. Cette action est définitive.`,
      confirmLabel: 'Supprimer',
    });
    if (!ok) return;
    await this.guarded(async () => {
      await this.dialogs.withReauth(() => this.api.deleteArchive(a.id));
      await this.load(this.folderId());
    });
  }

  protected openShares(a: ArchiveView): Promise<void> {
    this.link.set('');
    this.sharing.set(a);
    return this.guarded(async () => this.shares.set(await this.api.shares(a.id)));
  }

  protected async createShare(event: Event): Promise<void> {
    event.preventDefault();
    const a = this.sharing();
    if (!a || this.shareForm.invalid) return;
    this.busy.set(true);
    await this.guarded(async () => {
      const created = await this.dialogs.withReauth(() =>
        this.api.createShare(a.id, this.shareForm.getRawValue()),
      );
      if (created) {
        this.link.set(created.url);
        this.shares.set(await this.api.shares(a.id));
      }
    });
    this.busy.set(false);
  }

  protected revoke(l: ShareView): Promise<void> {
    return this.guarded(async () => {
      await this.api.revokeShare(l.id);
      this.shares.set(await this.api.shares(l.archiveId));
    });
  }
}
