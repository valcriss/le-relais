# Permissions par dossier racine

## Règle normative
Une ACL associe un référent à un dossier racine. Elle autorise toutes les fonctions du template destinées aux référents pour la racine et tous ses descendants, présents et futurs. Aucun droit spécifique à un enfant, aucune exclusion, aucun accès au seul sous-dossier. Par défaut refus. Les libellés de référents ne donnent aucun droit. Admin seul gère structure, données et ACL.

## Algorithme
Pour chaque requête : authentifier ; si admin appliquer ses restrictions d'opération ; sinon vérifier plan actif, absence de verrouillage/maintenance et session valide ; résoudre la racine depuis la ressource côté serveur ; vérifier ACL ; vérifier que l'action est destinée aux référents et que les garde-fous (OTP, confirmation, recette autorisée, partage autorisé) sont satisfaits. Ne pas faire confiance à rootId fourni par client. Les garde-fous d'action ne sont pas des ACL granulaires. Les référents consultent/téléchargent, exécutent recettes prévues, commentent, changent états des tâches et ajoutent tâches complémentaires ; aucun upload, modification d'instructions, suppression ou administration.

## Déplacement
Recalculer droits effectifs et afficher les gains/pertes avant validation. Déplacement racine sous autre racine supprime ACL propres après confirmation ; promotion d'un enfant en racine : proposition conservatrice, aucune ACL implicite (à confirmer dans implémentation). Vérifier impact sur archives, contacts, tâches, liens partagés, recettes en cours ; révoquer accès perdus. Aucun cycle. Prévisualisation exacte lecture seule par référent.

## Acceptation
Tester accès direct ID, listes, recherche, compteurs, SSE, fichiers, miniatures, archives, exports, logs et tâches inter-dossiers ; aucun nom ou métadonnée interdite. Refus hors activation. Tester nouveau descendant et déplacement concurrent. Vérifier autorisation avant lancement et durant opérations longues, avec finalisation de sécurité indépendante.

> Implémentation (lot 3) : voir [ADR 0016](adr/0016-dossiers-acl-documents.md) et les routes de `docs/20-api.md`.

## Implémentation (lot 5)
L'espace référent réutilise les services de dossiers avec un sujet `trusted` : mêmes filtres SQL par racine, 404 anti-divulgation, revérification à chaque requête, audit `trusted:<id>`. Test d'étanchéité : identifiant direct, listes, recherche, documents (Range), export, tâches et prérequis d'une autre racine.
