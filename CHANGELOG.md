# Changelog

Format [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versionnage [SemVer](https://semver.org/lang/fr/).

## [Non publié]

### Ajouté
- Lot 2 (tranche 1) : Prisma/PostgreSQL, setup protégé (jusqu'au TOTP), connexion mot de passe + TOTP/code de secours, sessions, CSRF, step-up, verrouillage, limitation de débit, audit en ajout seul, tests d'intégration sur base réelle, ADR 0014 (proposé).
- Lot 1 : tokens et thèmes clair/sombre, design system (icônes Lucide, badges, encadrés, fil d'Ariane, gabarit responsive), Storybook, prototype fictif de 10 écrans, tests Playwright (axe WCAG 2.2 AA, visuel, clavier, mobile), ADR 0013.
- Lot 0 : monorepo pnpm (frontend Angular, backend Fastify, agent Go, `@relais/contracts`), Makefile, Dockerfiles, Compose (base, dev, test), CI GitHub Actions, workflow de release manuel, ADR 0011 et 0012.
