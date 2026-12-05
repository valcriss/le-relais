import { ChangeDetectionStrategy, Component, Injectable, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { firstValueFrom } from 'rxjs';
import { AuthApi, ApiProblem, toProblem } from './api';

@Component({
  selector: 'rl-reauth-dialog',
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    ReactiveFormsModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>Confirmer votre identité</h2>
    <form (submit)="submit($event)">
      <mat-dialog-content>
        <p>Cette action sensible exige un nouveau code de votre application d’authentification.</p>
        <mat-form-field appearance="outline">
          <mat-label>Code TOTP à 6 chiffres</mat-label>
          <input
            matInput
            [formControl]="code"
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength="6"
            cdkFocusInitial
          />
        </mat-form-field>
        @if (error()) {
          <p class="rl-error" role="alert">{{ error() }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Annuler</button>
        <button mat-flat-button type="submit" [disabled]="busy()">Confirmer</button>
      </mat-dialog-actions>
    </form>
  `,
})
export class ReauthDialog {
  private readonly api = inject(AuthApi);
  private readonly ref = inject(MatDialogRef<ReauthDialog, boolean>);
  protected readonly code = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.pattern(/^\d{6}$/)],
  });
  protected readonly error = signal('');
  protected readonly busy = signal(false);

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    if (this.code.invalid) {
      this.error.set('Saisissez le code à 6 chiffres.');
      return;
    }
    this.busy.set(true);
    try {
      await this.api.stepUp(this.code.value);
      this.ref.close(true);
    } catch (e) {
      this.error.set(toProblem(e).message);
      this.busy.set(false);
    }
  }
}

export interface ConfirmData {
  title: string;
  message: string;
  confirmLabel: string;
}

@Component({
  selector: 'rl-confirm-dialog',
  imports: [MatDialogModule, MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ data.title }}</h2>
    <mat-dialog-content>{{ data.message }}</mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" [mat-dialog-close]="false" cdkFocusInitial>Annuler</button>
      <button mat-flat-button type="button" [mat-dialog-close]="true">
        {{ data.confirmLabel }}
      </button>
    </mat-dialog-actions>
  `,
})
export class ConfirmDialog {
  protected readonly data = inject<ConfirmData>(MAT_DIALOG_DATA);
}

/** Dialogues communs : confirmation d'une action destructive et réauthentification récente. */
@Injectable({ providedIn: 'root' })
export class Dialogs {
  private readonly dialog = inject(MatDialog);

  async confirm(data: ConfirmData): Promise<boolean> {
    const ref = this.dialog.open<ConfirmDialog, ConfirmData, boolean>(ConfirmDialog, { data });
    return (await firstValueFrom(ref.afterClosed())) === true;
  }

  /**
   * Exécute une action sensible ; si le serveur exige une réauthentification récente, demande un code TOTP
   * puis rejoue l'action une seule fois.
   */
  async withReauth<T>(action: () => Promise<T>): Promise<T | undefined> {
    try {
      return await action();
    } catch (e) {
      if (!(e instanceof ApiProblem) || e.code !== 'reauth_required') throw e;
    }
    const ref = this.dialog.open<ReauthDialog, undefined, boolean>(ReauthDialog);
    if ((await firstValueFrom(ref.afterClosed())) !== true) return undefined;
    return action();
  }
}
