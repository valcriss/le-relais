# Démarches et collaboration

## Modèle
Tâches préparées dans tous dossiers : titre, description Markdown, ordre, priorité critique/haute/normale/basse, échéance relative à activation, responsable facultatif. Attribution ne donne pas ACL. États À faire, En cours, En attente, Bloquée, Terminée, Sans suite. Les tâches originales restent immuables par référents ; ils changent état, commentent, créent tâches complémentaires dans dossiers autorisés, sans dépôt de fichiers. Historique auteur/date/changement/commentaire.

## Dépendances
Entre tâches y compris inter-dossiers, graphe acyclique. Bloquer les étapes dépendantes tant que prérequis non satisfait ; ne pas révéler nom/contenu d'un prérequis non autorisé. Définir au développement si Sans suite satisfait une dépendance (proposition : validation explicite). Associer recette autorisée ; réussite peut terminer tâche automatiquement ou attendre confirmation humaine selon configuration. Aucun déclenchement automatique d'opération destructive par échéance ou clôture.

## Tableau de bord
Filtres dossier, état, priorité, responsable, échéance ; compteurs et progression limités aux droits. Notifications configurables pour attribution, échéance, retard, export succès/échec, dépendance débloquée, commentaire. Modèles admin ; simulation isolée. Dossier à traiter/en cours/bloqué/terminé/sans suite ; statut dérivé et clôture humaine, reste consultable, aucune suppression.

## Activations
Créer instance des tâches par activation, historique conservé lors de reprise. Nouvelle activation repart des définitions originales, sans effacer anciennes exécutions. Tests de dépendance circulaire, attribution hors ACL, accès transversal, recette échouée, clôture, activation répétée et commentaires.
