# Identité visuelle et design system

## Direction
Inspiration Confluence sans copie exacte. Symbole de transmission (deux flèches/formes complémentaires), signature « Préparer demain, protéger ses proches. » Logo définitif à réaliser. Interface documentaire professionnelle, navigation latérale permanente, arborescence, fil d'Ariane, onglets contextuels, tableaux compacts, icônes Lucide avec libellés, recherche et menus contextuels. Pas de cartes décoratives, dégradés, glassmorphism, ombres fortes, grands arrondis, emojis, titres géants ou animations gratuites.

| Token | Clair / valeur |
|---|---|
| Primary | #0052CC |
| Primary dark | #0747A6 |
| Primary subtle | #DEEBFF |
| Text | #172B4D |
| Success | #216E4E |
| Warning | #B65C02 |
| Danger | #AE2E24 |
| Info | #1D7AFC |
| Surface | #FFFFFF |
| Sidebar | #F7F8F9 |
| Hover | #F1F2F4 |
| Border | #DFE1E6 |
| Dark surface/sidebar/hover/border | #1D2125 / #161A1D / #282E33 / #454F59 |

Centraliser tokens CSS, adapter couleurs aux contrastes WCAG 2.2 AA, ne pas coder couleurs dans composants métier. Inter local, JetBrains Mono local ; texte 14px, documentaire 15–16px, titre 28, section 20, sous-titre 16, secondaire 12–13, interligne 1.6, radius 4–6px. Thèmes clair/sombre/système, préférence persistante, tests deux thèmes. Desktop sidebar permanente, tablette rétractable, mobile menu dédié ; référents entièrement utilisables mobile, admin complexe priorité desktop.

## Composants
Angular Material + composants communs : boutons, formulaires, tableaux, onglets, arbre, breadcrumbs, menus, dialogues, états vides/erreur/chargement, progression, alertes, galerie, éditeur recettes. Lucide folder/server/container/files/images/globe/key-round/receipt/mail/archive/database/users/book-open/list-checks/shield-check/activity/download/settings/power/refresh-cw. Accessibilité clavier, focus, contrastes, labels, pas de couleur seule pour état.

## Documentation
Éditeur Markdown enrichi visuel et source, aperçu, titres/listes/tableaux/liens/images/code coloré/encadrés, brouillon automatique ; Markdown stockage/export, rendu sécurisé. Storybook clair/sombre, composants isolés. Playwright visuel et responsive. Prototype fictif avant métier : connexion, dashboard, arbre, application, documents, galerie, éditeur, recettes, espace référent, admin. Validation du rendu avant branchement backend.
