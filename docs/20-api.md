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
