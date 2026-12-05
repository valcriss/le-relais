# ADR 0013 — Socle visuel : outils et choix du lot 1

Statut : accepté (lot 1), sous réserve de la validation visuelle du propriétaire.

## Décisions
- Tokens CSS uniques (`apps/frontend/src/styles/_tokens.scss`), thèmes `data-theme` clair/sombre, préférence « système » persistée en `localStorage`. Angular Material est branché sur ces tokens (`_material-overrides.scss`) : aucune couleur propre à Material ni codée dans un composant.
- Les valeurs `warning` et `info` du thème clair sont légèrement assombries par rapport au tableau de `docs/23` (#B65C02 → #A14C00, #1D7AFC → #0B5CC2) pour tenir le contraste WCAG 2.2 AA sur leurs fonds ; `#1D7AFC` reste utilisé comme couleur de focus.
- Icônes : `@lucide/angular` (le paquet `lucide-angular` ne déclare pas Angular 22). Registre d'icônes explicite dans `design-system/icon.ts` pour limiter la taille du bundle.
- Polices locales via `@fontsource` (Inter, JetBrains Mono) : aucune requête vers un CDN.
- Storybook 11 (builder webpack Angular), **télémétrie désactivée** ; stories clair/sombre via la barre d'outils.
- Playwright (`tests/e2e`) : 10 écrans × 2 thèmes × desktop/mobile, audit axe WCAG 2.2 AA bloquant, captures de non-régression visuelle, parcours clavier et menu mobile. Variable `PLAYWRIGHT_CHROMIUM_PATH` pour un navigateur préinstallé.
- Budget de bundle initial : alerte relevée de 500 à 650 kB (Material + registre d'icônes) ; l'erreur reste à 1 MB.

## Limites connues
- Le logo est provisoire. Les 10 écrans du prototype utilisent exclusivement des données fictives et ne sont reliés à aucun backend (route `/prototype`, `/referent`) : ils seront retirés ou remplacés au fil des lots.
- Les captures de référence sont générées sous Linux ; une dérive de rendu entre environnements CI est possible et se traite par régénération explicite et revue visuelle, jamais par affaiblissement du seuil.
- Seuil de couverture frontend (85 % lignes / 80 % branches) appliqué via `coverageThresholds`.
