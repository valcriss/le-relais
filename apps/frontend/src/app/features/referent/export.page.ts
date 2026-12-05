import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { toProblem } from '../../core/api';
import { ReferentApi, ReferentStore } from '../../core/referent-api';
import { CalloutComponent, PageHeaderComponent } from '../../design-system';

/** Export documentaire : code à usage unique envoyé à l'adresse du lien, puis archive ZIP des dossiers autorisés. */
@Component({
  selector: 'rl-referent-export-page',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    CalloutComponent,
    PageHeaderComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../folders/folders.scss',
  template: `
    <rl-page-header
      title="Exporter les documents"
      subtitle="Archive des dossiers, instructions, procédures et documents qui vous sont accessibles"
    />
    <rl-callout kind="info" title="Confirmation par e-mail. ">
      Un code à 6 chiffres est envoyé à {{ store.session()?.email }}. Il ne sert qu’une fois.
      L’archive peut contenir des informations sensibles : conservez-la avec soin.
    </rl-callout>
    @if (error()) {
      <p class="rl-error" role="alert">{{ error() }}</p>
    }
    @if (notice()) {
      <p role="status">{{ notice() }}</p>
    }
    @if (step() === 'idle') {
      <button mat-flat-button type="button" [disabled]="busy()" (click)="request()">
        Recevoir un code
      </button>
    } @else if (step() === 'code') {
      <form (submit)="verify($event)">
        <mat-form-field appearance="outline">
          <mat-label>Code reçu par e-mail</mat-label>
          <input
            matInput
            [formControl]="code"
            inputmode="numeric"
            maxlength="6"
            autocomplete="one-time-code"
          />
        </mat-form-field>
        <div class="actions">
          <button mat-flat-button type="submit" [disabled]="busy() || code.invalid">Valider</button>
        </div>
      </form>
    } @else {
      <button mat-flat-button type="button" [disabled]="busy()" (click)="download()">
        Télécharger l’archive (ZIP)
      </button>
    }
  `,
})
export class ReferentExportPage {
  private readonly api = inject(ReferentApi);
  private readonly doc = inject(DOCUMENT);
  protected readonly store = inject(ReferentStore);
  protected readonly step = signal<'idle' | 'code' | 'ready'>('idle');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly code = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.pattern(/^\d{6}$/)],
  });

  protected request(): Promise<void> {
    return this.run(async () => {
      await this.api.requestCode();
      this.step.set('code');
      this.notice.set('Code envoyé. Il expire au bout de 10 minutes.');
    });
  }
  protected async verify(e: Event): Promise<void> {
    e.preventDefault();
    await this.run(async () => {
      await this.api.verifyCode(this.code.value);
      this.code.reset();
      this.step.set('ready');
      this.notice.set('Code validé : un téléchargement est autorisé.');
    });
  }
  protected download(): Promise<void> {
    return this.run(async () => {
      const blob = await this.api.exportArchive();
      const url = URL.createObjectURL(blob);
      const a = this.doc.createElement('a');
      a.href = url;
      a.download = 'export-documentaire.zip';
      a.click();
      URL.revokeObjectURL(url);
      this.step.set('idle');
      this.notice.set('Archive téléchargée. Pour un nouvel export, demandez un nouveau code.');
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
