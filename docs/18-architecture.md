# Architecture et conventions techniques

## Stack validée
Angular standalone, Angular Material + composants propres, Lucide, Storybook ; Node.js LTS, Fastify TypeScript, Prisma, PostgreSQL, pnpm ; agent Go ; REST/OpenAPI, SSE, HTTPS/mTLS, Docker Compose, Traefik, GitHub Actions/GHCR. Vitest, Go Test, Playwright, Mailpit. Versions stables maintenues et épinglées à l'initialisation. Monolithe modulaire, pas Kubernetes/microservices ni Redis.

## Déploiement
relais-frontend, relais-backend, relais-worker (même image backend, entrée différente), relais-postgres, relais-agent sur serveur cible. DB non publique, non-root lorsque possible, healthchecks, volumes dédiés. Console indépendante recommandée. Config infra par environnement/fichiers secrets : DB, clé principale, SETUP_TOKEN, URL, stockage, réseau ; admin : N/X, contacts, SMTP, modèles, destinations, recettes, supervision. Aucun secret commité. Environnement test distinct, Mailpit et DB/services fixtures.

## Organisation
apps/frontend, apps/backend, apps/agent ; packages/contracts, validation, shared ; tests/integration,e2e,security,restoration,fixtures ; infrastructure/docker,compose,traefik ; scripts ; docs ; .github/workflows ; compose.yml, compose.dev.yml, compose.test.yml, pnpm-workspace.yaml, .env.example. Backend modules domain/application/infrastructure/presentation/tests, règles hors routes et Prisma. Front core/shared/layouts/features/design-system, lazy loading, état simple sans NgRx systématique. Contrats agents versionnés et générés ou validés contre schémas communs.

## Asynchrone
File persistante PostgreSQL, workers notifications/sauvegardes et agents, transactions, locks, lease, retry/backoff, idempotence, annulation et état inconnu. Scheduler horloge injectable ; outbox pour effets externes. Ne jamais assimiler idempotence interne à exactement-une-fois SMTP. Choix bibliothèque queue et protocole précis à ADR. Flux streaming et Range, SSE authentifiés et filtrés. Séparer composants et privilèges malgré monorepo.

## Commandes prévues
make dev, stop, test-unit, test-integration, test-e2e, test-restore, check, build, security. SemVer, Conventional Commits, changelog, ADR. README et scripts reproductibles. Aucun de ces fichiers exécutables n'est livré au stade cadrage.
