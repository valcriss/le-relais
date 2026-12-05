# Le Relais

Préparer demain, protéger ses proches.

Application personnelle de continuité numérique et opérationnelle. Ce dépôt contient les spécifications et le **squelette du lot 0** (monorepo, tests de base, Docker, CI). Aucune fonctionnalité métier n'est encore implémentée.

Commencer par [project.md](project.md), puis [AGENTS.md](AGENTS.md) et [la roadmap](docs/24-roadmap.md). Les documents numérotés constituent les spécifications de référence.

## Démarrage
Prérequis : Node 22 (`.nvmrc`), pnpm 10, Go 1.24, Docker.

```
make install   # dépendances verrouillées
make check     # lint, types, tests unitaires + couverture, build
make dev       # pile Compose de développement (Mailpit inclus)
make test-e2e  # Playwright : 10 écrans du prototype, deux thèmes, mobile, accessibilité
pnpm --filter @relais/frontend storybook   # Storybook (http://localhost:6006)
pnpm --filter @relais/frontend dev         # prototype : /prototype/tableau-de-bord, /referent/accueil
```

`test-integration` et `test-restore` échouent volontairement tant que ces suites n'existent pas (lots 2 à 8). Les schémas OpenAPI et Prisma restent à produire.

Ne jamais intégrer de véritables coordonnées, identifiants, clés ou données clients au dépôt. Utiliser des exemples fictifs. L'exploitation réelle exige une qualification de sécurité, un test de restauration et une vérification des emails.
