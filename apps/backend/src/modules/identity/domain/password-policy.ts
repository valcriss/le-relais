import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@relais/contracts';

/** Retourne un message d'erreur, ou null si le mot de passe est acceptable. */
export function checkPassword(password: string, email: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Le mot de passe doit contenir au moins ${PASSWORD_MIN_LENGTH} caractères.`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Le mot de passe ne doit pas dépasser ${PASSWORD_MAX_LENGTH} caractères.`;
  }
  if (password.trim().length === 0) return 'Le mot de passe ne peut pas être vide.';
  if (password.toLowerCase() === email.toLowerCase()) {
    return "Le mot de passe ne doit pas être l'adresse e-mail.";
  }
  return null;
}
