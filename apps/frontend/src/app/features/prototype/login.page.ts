import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { CalloutComponent, LogoComponent, ThemeToggleComponent } from '../../design-system';

@Component({
  selector: 'rl-login-page',
  imports: [
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    LogoComponent,
    CalloutComponent,
    ThemeToggleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main>
      <div class="theme"><rl-theme-toggle /></div>
      <section aria-labelledby="titre">
        <rl-logo [size]="36" />
        <h1 id="titre">Connexion</h1>
        <p class="rl-muted">Préparer demain, protéger ses proches.</p>
        <form (submit)="$event.preventDefault()">
          <mat-form-field appearance="outline">
            <mat-label>Adresse e-mail</mat-label>
            <input matInput type="email" autocomplete="username" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Mot de passe</mat-label>
            <input matInput type="password" autocomplete="current-password" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Code à usage unique (TOTP)</mat-label>
            <input matInput inputmode="numeric" autocomplete="one-time-code" />
          </mat-form-field>
          <button mat-flat-button type="submit">Se connecter</button>
          <button mat-stroked-button type="button">Utiliser une Passkey</button>
        </form>
        <rl-callout kind="info" title="Prototype"
          >Aucune donnée n’est envoyée : écran de démonstration.</rl-callout
        >
      </section>
    </main>
  `,
  styles: `
    main {
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: var(--rl-space-4);
      position: relative;
    }
    .theme {
      position: absolute;
      top: var(--rl-space-4);
      right: var(--rl-space-4);
    }
    section {
      width: min(24rem, 100%);
    }
    form {
      display: grid;
      gap: var(--rl-space-1);
    }
  `,
})
export class LoginPage {}
