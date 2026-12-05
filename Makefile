.DEFAULT_GOAL := help
COMPOSE := docker compose -f compose.yml -f compose.dev.yml
.PHONY: help install secrets dev stop test-unit test-integration test-e2e test-restore check build security

help: ## Liste les commandes
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-18s %s\n", $$1, $$2}'

install: ## Installe les dépendances (versions verrouillées)
	pnpm install --frozen-lockfile

secrets: ## Génère les secrets locaux de développement
	@test -f secrets/postgres_password || (umask 077; head -c 32 /dev/urandom | base64 | tr -d '\n' > secrets/postgres_password)

dev: secrets ## Démarre la pile de développement (Compose + Mailpit)
	$(COMPOSE) up --build -d

stop: ## Arrête la pile de développement
	$(COMPOSE) down

test-unit: ## Tests unitaires avec seuils de couverture (TS puis Go)
	pnpm run test:coverage
	cd apps/agent && go test -cover ./...

test-integration: ## Tests d'intégration API/DB/agent (lot 2+)
	@echo "Non implémenté : aucune suite d'intégration n'existe encore (lot 2+)." >&2; exit 1

test-e2e: ## Tests E2E Playwright du prototype (PLAYWRIGHT_CHROMIUM_PATH pour un navigateur préinstallé)
	pnpm run test:e2e

test-restore: ## Tests de restauration (lot 8)
	@echo "Non implémenté : sauvegarde/restauration arrivent au lot 8." >&2; exit 1

check: ## Contrôles de base : lint, types, tests unitaires, build (Go inclus)
	pnpm run lint
	pnpm run typecheck
	$(MAKE) test-unit
	pnpm run build
	pnpm --filter @relais/frontend run build-storybook
	cd apps/agent && gofmt -l . | (! grep .) && go vet ./... && go build ./...
	@echo "Note : test-integration, test-e2e (long, à lancer séparément), test-restore et le scan de sécurité complet (Gitleaks, Trivy) ne sont pas implémentés localement."

build: ## Construit les images Docker (versionnées via RELAIS_VERSION)
	$(COMPOSE) build
	docker build -f infrastructure/docker/agent.Dockerfile --build-arg VERSION=$${RELAIS_VERSION:-0.1.0} -t ghcr.io/valcriss/le-relais-agent:$${RELAIS_VERSION:-0.1.0} .

security: ## Audit des dépendances (le reste : Gitleaks/Trivy en CI)
	pnpm audit --audit-level=high
