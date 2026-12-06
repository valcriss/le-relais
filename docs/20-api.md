# Contrats API — cadrage

REST JSON /api/v1, OpenAPI, schémas typés, pagination serveur, dates ISO8601 UTC, erreurs standardisées avec code/message/correlationId, aucun détail sensible. Les routes ci-dessous sont une proposition de contrat, à finaliser avec schémas et tests avant implémentation. Ne pas exposer de route admin au référent ; aucun token dans logs.

| Domaine | Routes indicatives |
|---|---|
| Setup/auth | POST /setup/start, /setup/complete, /auth/login, /auth/totp, /auth/passkeys/*, /auth/logout |
| Référent | POST /trusted/session, /trusted/step-up, /trusted/logout |
| Dossiers | GET/POST /folders, GET/PATCH/DELETE /folders/{id}, POST /folders/{id}/move-preview, /move |
| ACL | GET/PUT /roots/{id}/grants, GET /admin/preview/{userId} |
| Contacts/docs | /contacts, /folders/{id}/contacts, /procedures, /documents, /sources |
| Continuité | GET /continuity, POST /continuity/confirm, /continuity/deactivate, /security/lock |
| Notifications | /notification-templates, /mail/tests, /mail/deliveries |
| Simulation | POST /simulations, GET /simulations/{id}, POST /simulations/{id}/advance |
| Agents | /agents, /agents/enrollment, /agents/{id}/revoke ; protocole mTLS séparé |
| Recettes | /folders/{id}/recipes, POST /recipes/{id}/execute, /validate, /simulate |
| Jobs | GET /jobs/{id}, POST /jobs/{id}/cancel, GET /jobs/{id}/events (SSE) |
| Archives | /archives, /archives/{id}/download, /verify, /shares |
| Tâches | /folders/{id}/tasks, /tasks/{id}/status, /comments |
| Sauvegardes | /backups, /backups/{id}/verify, restauration setup/CLI |
| Santé | /health/live, /health/ready, /health/status, /metrics |

## Règles
GET sans effet opérationnel ; mutations explicites, CSRF pour sessions, validation backend. Liens d'email ouvrent page neutre puis POST. Codes 401/403/404 selon politique anti-divulgation cohérente, 409 conflit, 422 validation, 429 limite. Jobs longs 202 + ID. Range et streaming, revalidation ACL pour chaque plage et SSE. Idempotency key sur lancement, contrôle versions pour modifications concurrentes. API agent : enrôlement, récupération tâches, heartbeat, progression, résultats, flux fichiers autorisés ; identité et policy locales vérifiées, pas de commande libre. Schémas de pagination/erreur, événements SSE et version protocole à ADR.

## Routes implémentées (lot 2)
Préfixe /api/v1. Toutes les mutations exigent l'en-tête X-CSRF-Token (sauf /setup/start et /auth/login, protégés par l'origine) ; les actions marquées « réauth » exigent une réauthentification récente (10 min, TOTP via /auth/step-up).

| Route | Session | Rôle |
|---|---|---|
| GET /setup/status | aucune | { closed } |
| POST /setup/start | aucune (jeton) | compte + secret TOTP ; 404 une fois clos |
| GET /setup/progress ; POST /setup/totp | setup | avancement ; validation du TOTP |
| POST /setup/passkey/options, /setup/passkey/verify | setup | enrôlement Passkey |
| POST /setup/recovery-codes | setup | dix codes (affichés une fois) |
| POST /setup/complete | setup | finalisation transactionnelle ; session administrateur |
| GET /auth/session | aucune | état + jeton CSRF |
| POST /auth/login, /auth/totp, /auth/recovery | aucune / intermédiaire | connexion |
| POST /auth/passkey/options, /auth/passkey/verify | intermédiaire | connexion par Passkey |
| POST /auth/step-up, /auth/logout | complète | réauthentification, déconnexion |
| GET /auth/sessions ; DELETE /auth/sessions/{id} ; POST /auth/sessions/revoke-all | complète (réauth pour les mutations) | sessions |
| GET /auth/passkeys ; POST /auth/passkeys/options, /verify ; DELETE /auth/passkeys/{id} | complète (réauth pour les mutations) | Passkeys |
| GET /auth/recovery-codes ; POST /auth/recovery-codes/regenerate | complète (réauth pour la régénération) | codes de secours |
| GET /auth/login-history | complète | historique |
| GET/POST/DELETE /security/lockdown | complète (réauth pour POST/DELETE) | verrouillage d'urgence |

## Routes implémentées (lot 3)
Préfixe /api/v1, session administrateur complète requise partout (refus par défaut : 401 sans session). Mutations avec X-CSRF-Token. « réauth » : réauthentification récente exigée. Une ressource inexistante et une ressource non autorisée répondent toutes deux 404 (anti-divulgation). Pagination des listes : `limit` et `offset` (chaînes numériques).

| Route | Rôle |
|---|---|
| GET /templates | les dix modèles intégrés (immuables, ADR 0007) |
| GET /folders?search=&limit=&offset= ; POST /folders | liste filtrée par droits (recherche sur le nom) ; création (modèle, nom, parent) |
| GET/PATCH/DELETE /folders/{id} | fiche ; modification avec contrôle de version (409 `version_conflict`) ; suppression (réauth) |
| POST /folders/{id}/move-preview ; POST /folders/{id}/move | aperçu des changements de droits ; déplacement (409 `folder_cycle`, 403 `reauth_required` si des droits sont perdus, `confirmLosses` obligatoire) |
| GET/POST /trusted-users ; DELETE /trusted-users/{id} | personnes de confiance (profil minimal avant le lot 5 ; suppression : réauth) |
| GET/PUT /roots/{id}/grants | droits d'une RACINE uniquement (409 `not_a_root` sinon ; PUT : réauth) |
| GET /admin/preview/{trustedUserId} | aperçu en lecture seule des dossiers visibles par une personne |
| GET/POST /contacts ; PATCH/DELETE /contacts/{id} | annuaire global |
| GET /folders/{id}/contacts ; PUT/DELETE /folders/{id}/contacts/{contactId} | association contact-dossier (rôle, priorité, circonstances) |
| GET/POST /folders/{id}/procedures ; PATCH/DELETE /procedures/{id} | procédures Markdown |
| GET/POST /folders/{id}/documents ; PATCH/DELETE /documents/{id} | documents internes ; dépôt en flux `application/octet-stream` (nom dans `X-File-Name`, limite `RELAIS_MAX_UPLOAD_MB`) |
| GET /documents/{id}/content?inline=0\|1 | contenu déchiffré à la volée, Range supporté (416 si invalide) ; aperçu en ligne limité aux types sûrs, CSP `default-src 'none'`, `nosniff` |

## Routes implémentées (lot 4)
Préfixe /api/v1, session administrateur complète requise (401 sinon), sauf les deux confirmations publiques. « réauth » : réauthentification récente exigée.

| Route | Rôle |
|---|---|
| POST /confirmation ; POST /simulation-confirmation | confirmation par jeton (corps `{token}`, publiques, débit limité) ; un jeton de l'autre contexte est refusé |
| GET /continuity | état du plan, échéances, incidents |
| PUT /continuity/settings ; POST /continuity/arm, /disarm, /takeover | réglages N/X/heure/fuseau/fréquence des tests ; armement ; reprise de contrôle (réauth) |
| POST /continuity/confirm | confirmation manuelle (409 `continuity_active` après activation) |
| POST /continuity/maintenance/start, /maintenance/end ; POST /continuity/scheduler/unblock | maintenance (échéances décalées) ; déblocage du scheduler (réauth) |
| GET /notifications/templates ; PUT/DELETE /notifications/templates/{key} ; POST …/{key}/preview | modèles (PUT/DELETE : réauth) ; aperçu avec valeurs fictives |
| GET/POST /notifications/test-addresses ; POST …/{id}/verify ; DELETE …/{id} | adresses de test (code à 6 chiffres) |
| POST /notifications/tests ; GET /notifications/deliveries?scope=real\|test ; POST …/{id}/result, /{id}/retry | tests de délivrabilité, historique, constat manuel, nouvelle tentative |
| GET /notifications/diagnostics | SMTP, SPF, DMARC (DKIM non vérifiable par DNS) |
| GET/POST /simulations ; GET /simulations/{id} ; POST …/{id}/advance, /confirm, /cancel | simulations isolées (409 `no_test_address`, `allowlist_overlaps_real`, `too_many_simulations`) |

## Routes implémentées (lot 5)
Préfixe /api/v1. « admin » : session administrateur complète (401 sinon) ; « référent » : cookie `relais_referent` d'une session liée à l'activation en cours (401 sinon). Les deux cookies sont indépendants.

| Route | Rôle |
|---|---|
| GET/PATCH /trusted-users/{id} | admin : profil (prénom, libellé, téléphone, message d'accueil, partage des coordonnées), adresses et état des liens (jamais le lien) |
| POST /trusted-users/{id}/emails ; POST …/{emailId}/resend, /verify ; DELETE …/{emailId} | admin : adresses (5 au plus), code de vérification à 6 chiffres ; retrait (réauth) |
| POST /trusted-users/{id}/emails/{emailId}/link/regenerate, /link/revoke ; POST /trusted-users/{id}/revoke-sessions | admin (réauth) : régénération, révocation, coupure des sessions |
| GET/POST /folders/{id}/tasks ; PATCH/DELETE /task-definitions/{id} ; GET /activations/latest/tasks | admin : démarches préparées (409 `task_cycle`), instances de la dernière activation |
| POST /referent/exchange | public, débit limité : jeton du lien → session (cookie, CSRF) ; 403 hors plan actif, 401 lien invalide |
| GET /referent/session ; POST /referent/logout | référent : profil de session (adresse masquée) ; déconnexion |
| GET /referent/dashboard ; GET /referent/folders[/{id}[/procedures\|contacts\|documents]] ; GET /referent/documents/{id}/content ; GET /referent/search?q= ; GET /referent/directory | référent : lecture filtrée par les droits de racine (404 anti-divulgation, notes de contacts masquées, Range) |
| GET /referent/tasks[/{id}] ; PATCH /referent/tasks/{id}/status ; POST /referent/tasks/{id}/comments ; POST /referent/folders/{id}/tasks | référent : démarches, états (409 `blocked_by_dependency`), commentaires, tâches complémentaires (409 `too_many_tasks`) |
| POST /referent/otp/request, /otp/verify | référent : code à usage unique (429 en deçà de 30 s, 422 code invalide, 409 `code_expired` expiré ou trop d'essais) |
| POST /referent/exports | référent : archive ZIP des dossiers autorisés ; 403 `otp_required` sans autorisation, 413 `export_too_large` |

## Routes implémentées (lot 6)
Préfixe /api/v1. « admin » : session administrateur complète (401 sinon) ; « sensible » : réauthentification récente (403 `reauth_required`) et origine contrôlée.

| Route | Rôle |
|---|---|
| GET /agents ; GET /agents/{id} | admin : agents, état, version, ressources déclarées |
| POST /agents/enrollment | admin, sensible : crée l'agent en attente et un jeton affiché **une seule fois** (avec URL de l'écoute et empreinte de l'autorité) |
| POST /agents/{id}/revoke ; DELETE /agents/{id} | admin, sensible : révocation immédiate ; suppression (supprime les sources) |
| GET/POST /folders/{id}/sources ; PATCH/DELETE /sources/{id} | admin : sources de fichiers d'un dossier (422 ressource non déclarée) |
| GET /sources/{id}/list?path= ; /content?path=&inline= ; /thumb?path= | admin : parcours, contenu (Range, 416), miniature JPEG ; 404 hors confinement, 503 `agent_unavailable`, 504 `agent_timeout` |
| GET /referent/folders/{id}/sources ; GET /referent/sources/{id}/list, /content, /thumb | référent : mêmes lectures filtrées par les droits de racine (contenu en pièce jointe) |

Écoute des agents (port distinct, mTLS) : `POST /agent/v1/enroll` (jeton), `POST /agent/v1/heartbeat`, `POST /agent/v1/renew`, `GET /agent/v1/poll?wait=0..30`, `POST /agent/v1/jobs/{id}/result` (corps en flux, en-têtes `x-relais-status` et `x-relais-meta`). Toute requête hors enrôlement sans certificat client valide : refus de la connexion TLS ou 401.

## Recettes, archives et partage (lot 7)
Administrateur (session complète, origine contrôlée) : `GET|POST /destinations`, `DELETE /destinations/:id`, `GET|POST /folders/:id/recipes`, `PUT|DELETE /recipes/:id`, `POST /recipes/:id/run`, `GET /recipes/:id/jobs`, `GET /jobs/:id`, `POST /jobs/:id/cancel`, `GET /folders/:id/archives`, `POST /archives/:id/verify`, `PATCH|DELETE /archives/:id`, `POST /archives/:id/key`, `GET /archives/:id/download` (ré-authentification récente), `GET|POST /archives/:id/shares`, `DELETE /shares/:id`. Public : `GET /share/:token/download` (404 uniforme en cas d'échec).

## Système et sauvegardes (lot 8)
Public : `GET /health/live`, `GET /health/ready` (200 ou 503, corps minimal) ; `GET /metrics` (jeton `Authorization: Bearer`, 404 sinon). Administrateur (session complète, origine contrôlée) : `GET /api/v1/system/status`, `GET /api/v1/backups`, `PUT /api/v1/backups/settings`, `POST /api/v1/backups/:name/verify`, `PATCH /api/v1/backups/:name` (protection). Avec ré-authentification récente : `POST /api/v1/backups`, `POST /api/v1/backups/key`, `GET /api/v1/backups/:name/download` (journalisé ; `Range: bytes=0-0` = sonde sans copie), `DELETE /api/v1/backups/:name`, `POST /api/v1/system/maintenance/start|end`, `POST /api/v1/system/safe-mode/release`. Erreurs : 404 `not_found`, 409 `backup_busy` / `already_in_maintenance` / `not_in_maintenance` / `not_in_safe_mode`, 503 `safe_mode` (agents). La restauration n'a **aucune route** : CLI uniquement.
