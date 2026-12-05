import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { FolderDetail, TemplateId, TemplateSpec } from '@relais/contracts';
import { toProblem } from '../../core/api';
import { FoldersApi } from '../../core/folders-api';
import { IconComponent, isIconName } from '../../design-system';

export interface NewFolderData {
  parentId: string | null;
  parentName: string | null;
}

/** Création d'un dossier : le template est choisi ici une fois pour toutes (immuable ensuite). */
@Component({
  selector: 'rl-new-folder-dialog',
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    ReactiveFormsModule,
    IconComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './folders.scss',
  template: `
    <h2 mat-dialog-title>Nouveau dossier</h2>
    <form (submit)="submit($event)">
      <mat-dialog-content>
        <p class="rl-muted">
          @if (data.parentName) {
            Dans « {{ data.parentName }} ».
          } @else {
            Dossier racine : les droits d’accès se définissent sur les racines.
          }
        </p>
        <mat-form-field appearance="outline">
          <mat-label>Nom du dossier</mat-label>
          <input matInput [formControl]="name" maxlength="200" cdkFocusInitial />
        </mat-form-field>
        <fieldset class="choices">
          <legend>Type de dossier (définitif)</legend>
          @for (t of templates(); track t.id) {
            <label class="choice">
              <input
                type="radio"
                name="template"
                [value]="t.id"
                [checked]="template() === t.id"
                (change)="template.set(t.id)"
              />
              <span>
                @if (icon(t); as ic) {
                  <rl-icon [name]="ic" />
                }
                <strong> {{ t.label }}</strong><br />
                <span class="rl-muted">{{ t.description }}</span>
              </span>
            </label>
          }
        </fieldset>
        @if (error()) {
          <p class="rl-error" role="alert">{{ error() }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Annuler</button>
        <button mat-flat-button type="submit" [disabled]="busy()">Créer le dossier</button>
      </mat-dialog-actions>
    </form>
  `,
})
export class NewFolderDialog implements OnInit {
  protected readonly data = inject<NewFolderData>(MAT_DIALOG_DATA);
  private readonly api = inject(FoldersApi);
  private readonly ref = inject(MatDialogRef<NewFolderDialog, FolderDetail>);
  protected readonly templates = signal<TemplateSpec[]>([]);
  protected readonly template = signal<TemplateId>('generic');
  protected readonly name = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.maxLength(200)],
  });
  protected readonly error = signal('');
  protected readonly busy = signal(false);

  async ngOnInit(): Promise<void> {
    try {
      this.templates.set(await this.api.templates());
    } catch (e) {
      this.error.set(toProblem(e).message);
    }
  }

  protected icon(t: TemplateSpec) {
    return isIconName(t.icon) ? t.icon : null;
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.name.value.trim();
    if (!name) {
      this.error.set('Indiquez le nom du dossier.');
      return;
    }
    this.busy.set(true);
    try {
      this.ref.close(
        await this.api.createFolder({
          template: this.template(),
          name,
          parentId: this.data.parentId,
        }),
      );
    } catch (e) {
      this.error.set(toProblem(e).message);
      this.busy.set(false);
    }
  }
}
