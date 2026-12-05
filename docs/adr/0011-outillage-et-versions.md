# ADR 0011 — Outillage du monorepo et versions épinglées

Statut : accepté (lot 0).

## Décision
- pnpm 10 (workspaces), Node 22 LTS (`.nvmrc`), TypeScript 6.0.3 : version imposée par la plage supportée d'Angular 22 (TypeScript 7 non retenu à ce stade).
- Versions exactes (sans `^`) dans les `package.json`, `pnpm-lock.yaml` versionné, installation `--frozen-lockfile`.
- Angular 22 standalone zoneless, Vitest 5 (runner Angular et backend), Fastify 5, `@fastify/helmet`.
- ESLint 10 + typescript-eslint + Prettier. Prettier ignore `docs/` et `*.md` : les spécifications ne sont pas reformatées automatiquement.
- Packages partagés compilés par `tsc` vers `dist` (`@relais/contracts`). `shared` et `validation` seront créés quand un besoin concret apparaîtra.
- Prisma est reporté au lot 2 (premier schéma réel) ; Prisma 8 n'existe qu'en release candidate à la date du lot 0, la version stable est à vérifier avant installation.
- Images : Node alpine, nginx-unprivileged, distroless nonroot, healthchecks ; tags SemVer. Épinglage par digest à ajouter lors de la première publication.

## Conséquences
Montées de version volontaires et testées. Les actions GitHub sont référencées par tag majeur ; un épinglage par SHA reste à faire avant exploitation.
