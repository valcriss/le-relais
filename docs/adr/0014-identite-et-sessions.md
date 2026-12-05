# ADR 0014 — Identité, sessions et secrets (lot 2, tranche 1)

Statut : **proposé** — paramètres à valider par le propriétaire (la spécification demande de les fixer avant implémentation).

## Décisions techniques
- Prisma **7.10.1** (dernière version stable ; la 8 n'existe qu'en release candidate), adaptateur `pg`, migrations SQL versionnées. Le journal d'audit est protégé par un déclencheur SQL (ni UPDATE ni DELETE) ; le propriétaire est unique par index SQL.
- Mot de passe : Argon2id (19 MiB, 2 itérations, 1 voie), 12 à 128 caractères, refus si identique à l'e-mail. Pas de liste de mots de passe courants à ce stade.
- Clé principale : fichier secret de 32 octets (base64) hors base. Sous-clés par HKDF-SHA256. Secrets scellés en AES-256-GCM, format `base64url(version | nonce 12 | chiffré | tag 16)`, contexte lié en AAD. Jetons de session, CSRF et codes de secours : empreinte HMAC-SHA256 à clé dérivée (jetons aléatoires 256 bits ; codes de secours 16 caractères, ~79 bits). Rotation de la clé principale : **non spécifiée**, à traiter avant production.
- TOTP : SHA-1, 6 chiffres, 30 s, fenêtre ±1 pas ; chaque pas n'est consommable qu'une fois (mise à jour conditionnelle atomique) — le rejeu est refusé.
- Sessions : jeton opaque, cookie `__Host-relais_session` (`Secure`, `HttpOnly`, `SameSite=Strict`) ; hors HTTPS de développement, `RELAIS_COOKIE_SECURE=false` donne `relais_session`. Nouveau jeton à chaque élévation (anti-fixation). CSRF : en-tête `X-CSRF-Token` lié à la session sur toute mutation, contrôle de l'en-tête `Origin` (y compris avant connexion), corps JSON exclusivement (415 sinon).
- Les champs inconnus d'une requête sont refusés (422), jamais supprimés silencieusement.

## Paramètres proposés (`policies.ts`)
| Paramètre | Valeur |
|---|---|
| Session intermédiaire (après mot de passe) | 5 min |
| Session administrateur | 30 min d'inactivité, 12 h absolues |
| Réauthentification récente (nouveau code TOTP) | 10 min |
| Verrouillage | 5 échecs consécutifs (mot de passe, TOTP ou secours) → 15 min |
| Limiteur par IP | 10 requêtes/min sur les routes d'authentification, 300/min global |
| Setup | session de 30 min ; un setup non terminé est remplacé au redémarrage de l'assistant |

La révocation de sessions exige une réauthentification récente.

## Périmètre
Tranche 1 : base, setup jusqu'à la validation du TOTP, connexion mot de passe + TOTP ou code de secours, sessions, CSRF, step-up, audit, limitation de débit.
Tranche 2 (voir [ADR 0015](0015-passkeys-notifications-e2e.md)) : Passkeys WebAuthn, finalisation du setup, codes de récupération, interface Angular, E2E, notification et historique de connexion, verrouillage d'urgence, régénération des codes. Jeton CSRF désormais dérivé du jeton de session.

**Toujours ouvert, à décider par le propriétaire** : validation des paramètres du tableau ci-dessus ; rotation de la clé principale ; RP ID WebAuthn ; procédure de récupération hors ligne (proposition : `docs/25-recovery-procedure.md`).
