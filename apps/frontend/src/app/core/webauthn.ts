/**
 * Passerelle WebAuthn du navigateur (API JSON native : pas de dépendance). Les erreurs sont converties en
 * messages français ; la cause technique n'est jamais affichée.
 */
import { Injectable } from '@angular/core';

export class WebAuthnError extends Error {}

type Json = Record<string, unknown>;

function supported(): boolean {
  return (
    typeof PublicKeyCredential !== 'undefined' &&
    typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function' &&
    typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function' &&
    !!navigator.credentials
  );
}

function explain(e: unknown): WebAuthnError {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return new WebAuthnError('Opération annulée ou expirée. Réessayez.');
  }
  if (name === 'InvalidStateError') {
    return new WebAuthnError('Cet authentificateur est déjà enregistré.');
  }
  return new WebAuthnError("La Passkey n'a pas pu être utilisée sur cet appareil.");
}

function ensure(): void {
  if (!supported()) {
    throw new WebAuthnError(
      "Ce navigateur ne gère pas les Passkeys (ou la page n'est pas servie en HTTPS).",
    );
  }
}

/** Crée une Passkey à partir des options JSON du serveur ; retourne la réponse au format JSON. */
export async function createPasskey(options: Json): Promise<Json> {
  ensure();
  try {
    const cred = (await navigator.credentials.create({
      publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(
        options as unknown as PublicKeyCredentialCreationOptionsJSON,
      ),
    })) as PublicKeyCredential | null;
    if (!cred) throw new WebAuthnError('Aucune Passkey créée.');
    return cred.toJSON() as unknown as Json;
  } catch (e) {
    throw e instanceof WebAuthnError ? e : explain(e);
  }
}

/** Obtient une assertion à partir des options JSON du serveur. */
export async function getPasskey(options: Json): Promise<Json> {
  ensure();
  try {
    const cred = (await navigator.credentials.get({
      publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(
        options as unknown as PublicKeyCredentialRequestOptionsJSON,
      ),
    })) as PublicKeyCredential | null;
    if (!cred) throw new WebAuthnError('Aucune Passkey utilisée.');
    return cred.toJSON() as unknown as Json;
  } catch (e) {
    throw e instanceof WebAuthnError ? e : explain(e);
  }
}

/** Point d'injection (remplaçable en test) vers les fonctions WebAuthn du navigateur. */
@Injectable({ providedIn: 'root' })
export class WebAuthnClient {
  readonly create = createPasskey;
  readonly get = getPasskey;
}
