# ADR 0022 — Qualification : refus par défaut vérifié, restauration sur seconde base, SBOM (lot 9, tranche 1)

Statut : **proposé**.

## Décisions
- **Table des routes.** L'application enregistre (méthode, URL, présence d'un garde `onRequest`/`preValidation`/`preHandler`) de chaque route (`app.routeTable`, lecture seule, hook `onRoute`). Un test exige que toute route sans garde figure dans une liste publique **justifiée** et que cette liste ne contienne aucune route disparue. Une nouvelle route oubliée sans garde fait échouer la CI : le refus par défaut devient une propriété vérifiée, non une convention.
- **Flux de journaux injectable** (`AppDeps.logStream`, tests seulement) pour prouver qu'aucun secret n'est journalisé, au niveau `trace`.
- **Restauration sur seconde base** : un test crée une base `relais_restore_test` migrée, restaure une sauvegarde de la base source avec des dossiers et un trousseau neufs, compare les comptes table par table et vérifie l'isolation de la source. Exige un rôle PostgreSQL autorisé à créer une base (c'est le cas du superutilisateur de la base de test locale et de la CI).
- **SBOM** CycloneDX et rapport de licences Trivy comme artefacts de CI (conservation 30 jours). Le rapport de licences **n'est pas bloquant**.

## À valider par le propriétaire
1. **Politique de licences** (liste autorisée / interdite) avant de rendre le contrôle bloquant.
2. Durée de conservation des artefacts de CI (30 jours proposés).
3. Périmètre de la qualification réelle (voir [docs/26](../26-qualification.md)) et critère explicite d'armement du plan.

## Non livré
Compose éphémère complet avec Playwright sur la console restaurée, Firefox/WebKit, ZAP, SAST, scan Trivy des images, tests SSRF (aucune fonctionnalité sortante), scénarios de résilience de bout en bout, test périodique de restauration.

## Dépendances ajoutées
Aucune (le test utilise `pg`, déjà présent ; les actions Trivy et d'artefacts sont déjà employées par la CI).
