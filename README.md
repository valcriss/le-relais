# Le Relais

Préparer demain, protéger ses proches.

Application personnelle de continuité numérique et opérationnelle. Ce dépôt contient les spécifications, le socle (lots 0 et 1) et la **sécurité d'accès du lot 2** (installation, MFA, Passkeys, sessions, centre de sécurité), les **dossiers du lot 3** la **continuité du lot 4** (plan, relances, e-mails, test de délivrabilité, simulation isolée), les **personnes de confiance du lot 5** (liens d'accès, démarches, export) et les **agents du lot 6** (agent Go, enrôlement mTLS, sources de fichiers en lecture seule, galerie, santé) et les **recettes du lot 7** (sauvegardes de fichiers et de commandes préautorisées, archives chiffrées, destinations locales, partage temporaire) et la **pérennité du lot 8** (sauvegarde locale chiffrée de la console, restauration en mode sécurisé, CLI `relais`, santé et maintenance). Docker, S3/Rclone/SFTP, les alertes externes, la récupération hors ligne de l'accès administrateur et l'accès référent aux recettes ne sont pas encore implémentés.

Commencer par [project.md](project.md), puis [AGENTS.md](AGENTS.md) et [la roadmap](docs/24-roadmap.md). Les documents numérotés constituent les spécifications de référence.

## Démarrage
Prérequis : Node 22 (`.nvmrc`), pnpm 10, Go 1.24, Docker.

```
make install   # dépendances verrouillées
make check     # lint, types, tests unitaires + couverture, build
make dev       # pile Compose de développement (Mailpit inclus)
make test-integration  # API/DB (PostgreSQL de test, voir ci-dessous)
make test-e2e  # Playwright : prototype (visuel, accessibilité) et parcours d'authentification réels
pnpm --filter @relais/frontend storybook   # Storybook (http://localhost:6006)
pnpm --filter @relais/frontend dev         # prototype : /prototype/tableau-de-bord, /referent/accueil
```

### Environnement de test local
```
docker compose -f compose.test.yml up -d     # PostgreSQL de test (55432) et Mailpit (SMTP 51025, API 58025), loopback uniquement
export TEST_DATABASE_URL=postgresql://relais_test:test-uniquement@127.0.0.1:55432/relais_test   # le nom de la base doit contenir « test »
pnpm exec playwright install chromium
```
Les tests d'intégration et E2E n'envoient jamais d'e-mail ailleurs que vers Mailpit. Les E2E d'authentification démarrent un backend de test dédié (`apps/backend/test/e2e-server.ts`) et la SPA via `ng serve` (proxy `/api`), puis pilotent Chromium avec un authentificateur WebAuthn virtuel. Les captures visuelles de référence du prototype sont Linux : sous un autre système, lancer `--grep-invert "stable visuellement"`.

### Configuration d'identité
`RELAIS_WEBAUTHN_RP_ID` (domaine des Passkeys — **à fixer avant la première installation réelle**, ADR 0015), `RELAIS_SMTP_URL` (transport explicite ; absent = aucun e-mail), `RELAIS_MAIL_FROM`. Voir [ADR 0014](docs/adr/0014-identite-et-sessions.md), [ADR 0015](docs/adr/0015-passkeys-notifications-e2e.md) et la [procédure de récupération proposée](docs/25-recovery-procedure.md).

### Personnes de confiance
`RELAIS_MAX_EXPORT_MB` (256 par défaut, 1 à 2048) limite l'export documentaire. Les liens d'accès sont envoyés à l'activation du plan ; l'adresse d'une personne de confiance ne peut jamais servir d'adresse de test. Voir l'[ADR 0018](docs/adr/0018-referents-liens-taches-exports.md).

### Documents et dossiers
`RELAIS_STORAGE_DIR` (documents chiffrés, volume `relais-files` : **à sauvegarder avec la base**), `RELAIS_MAX_UPLOAD_MB` (100 par défaut ; aligner `client_max_body_size` de nginx), `RELAIS_API_RATE_LIMIT` (300/min/IP). Voir l'[ADR 0016](docs/adr/0016-dossiers-acl-documents.md).

`test-restore` échoue volontairement tant que la sauvegarde/restauration (lot 8) n'existe pas. Les schémas OpenAPI restent à produire.

Ne jamais intégrer de véritables coordonnées, identifiants, clés ou données clients au dépôt. Utiliser des exemples fictifs. L'exploitation réelle exige une qualification de sécurité, un test de restauration et une vérification des emails.

## Sauvegarde et restauration de la console (lot 8)
Variables : `RELAIS_BACKUP_DIR` (volume `relais-backups`), `RELAIS_METRICS_TOKEN(_FILE)`. Page **Système** (santé, maintenance, sauvegardes) puis, sur le serveur :

```sh
docker compose run --rm backend node dist/cli.js backup create
docker compose run --rm backend node dist/cli.js backup list
docker compose run --rm backend node dist/cli.js backup verify <fichier.rlb>
# Restauration : console arrêtée, clé de sauvegarde dans un FICHIER, clé principale d'origine
docker compose run --rm backend node dist/cli.js backup restore <fichier.rlb> --key-file <clé> --dry-run
docker compose run --rm backend node dist/cli.js backup restore <fichier.rlb> --key-file <clé> --yes [--replace]
```

La clé de sauvegarde (page Système, ré-authentification) et la clé principale ne sont **jamais** dans la sauvegarde : conservez-les, ainsi qu'une copie des fichiers `.rlb`, **hors du serveur**. Après restauration, la console démarre en **mode sécurisé** ; reconnectez-vous puis validez la reprise. Voir l'[ADR 0021](docs/adr/0021-sauvegardes-supervision-maintenance.md) et [docs/15](docs/15-backup-restore.md).
