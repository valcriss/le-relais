# Espace des personnes de confiance

Accueil personnalisé par personne (message général de secours), explication absence de réponse != décès, page Commencer ici avec instructions. Tableau de bord compteurs dossiers/démarches/archives, actions prioritaires ; navigation Accueil, Dossiers, Démarches, Archives, Contacts, Activité, Instructions, Aide, Déconnexion. Arborescence et grille, recherche globale sur titres/descriptions/procédures/contacts/noms fichiers/tâches/archives, strictement filtrée. Annuaire des référents avec visibilité configurable. Aide embarquée : accès, dossiers, tâches, exports, partage, problèmes. Aucun écran admin accessible.

## Utilisation
Même design system que admin. Libellés français, icônes avec texte, fil d'Ariane, erreurs compréhensibles, avertissements avant action disruptive. Mobile/tablette/desktop, clavier, WCAG 2.2 AA comme objectif. Mode clair/sombre/système. Prévisualisation admin lecture seule et simulation interactive isolée.

## Export autonome
PDF, HTML navigable hors ligne, ZIP des documents/instructions autorisés ; ressources massives via recettes. Ne jamais inclure tokens, secrets, dossiers interdits ou métadonnées hors ACL. Les exports documentaires sensibles doivent être remis et conservés de façon sûre. Déconnexion et session révoquée conduisent à page neutre. Tests Playwright parcours complet et vérification API.

## Implémentation (lot 5)
Routes SPA : `/acces` (entrée par lien, fragment `#t=` effacé, bouton explicite), `/acces/terminee` (page neutre), `/referent/{accueil,dossiers,dossiers/:id,demarches,recherche,annuaire,export}`, `/referent/deconnexion`. Administration : `/personnes` (profil, adresses, liens, sessions) et `/dossiers/:id/demarches`. Export PDF et téléchargement de base de données : non livrés.
