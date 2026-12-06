# Recettes et moteur d’exécution

## Configuration
Plusieurs recettes par dossier Serveur/Application/Sauvegarde. Nom, description, instructions avant exécution, version immuable pour chaque lancement, étapes ordonnées et formulaires typés dans éditeur visuel (ajouter/supprimer/réordonner/configurer). Admin seul édite. Référent autorisé lance les recettes prévues, sans paramètres libres. Les ressources et destinations sont préautorisées.

| Étapes | Paramètres attendus |
|---|---|
| Dump MySQL/MariaDB, PostgreSQL, SQLite cohérent | Ressource déclarée, secret référencé, sortie |
| Fichier/répertoire/volume | Identifiant source, sortie |
| Compose, métadonnées Docker, Git local | Ressource, sélection autorisée, exclusion secrets |
| Arrêt/démarrage/redémarrage conteneur ou stack | Ressource déclarée, timeout |
| Script local | ID autorisé, aucune commande/argument libre |
| Documentation et pièces jointes | IDs de documents autorisés |
| Compression/chiffrement/intégrité | Format, politique, clé ou destinataire |
| Transfert | Destination préconfigurée |

## Exécution
Stratégies à chaud, interruption explicite, personnalisée. Utiliser dump transactionnel ou snapshot adapté, SQLite backup API ou équivalent cohérent ; cohérence fichiers/BDD à documenter par recette. Ne pas arrêter la BDD avant son dump sans stratégie appropriée. Les étapes disruptives et scripts par défaut exigent confirmation renforcée et OTP pour référent. Aucune action disruptive implicite. Erreur par étape : arrêter, continuer (résultat partiel explicite), retry configurable. Finalisations même en échec/annulation, restaurer état initial des services lorsque prévu ; ne pas redémarrer un service initialement arrêté par erreur. Persister intention avant effet et réconcilier après crash. Échec de finalisation = alerte explicite, pas de succès.

## Jobs
File persistante PostgreSQL, concurrence configurable par agent (1 par défaut proposé), verrou ressource partagée, délai, annulation sûre, espace préalable, progression SSE (indéterminée si inconnue), logs filtrés, historique (auteur, version, agent, dates, durée, résultat, artefacts). Fermer navigateur n'arrête pas job. Vérifier autorisation avant et pendant, révoquer nouveaux accès ; finalisations de sécurité restent possibles. États proposés QUEUED/RUNNING/CANCELLING/SUCCEEDED/PARTIAL/FAILED/CANCELLED/UNKNOWN. Planification facultative, exclusivement non disruptive, même avant activation, alertes échec admin ; scripts non planifiables sauf classification explicite et sûre à spécifier.

## Tests admin
Validation sans effet, simulation sans agent réel, test réel explicite (avertissement si interruption), aucun email référent. Tester dump restaurable, erreur étape, finalisation, crash, annulation, contention, disque plein, révocation, planification et progression.

## Implémentation (lot 7, ADR 0020 proposé)
Livré : étapes fichiers et commandes préautorisées, rétablissement obligatoire des commandes perturbantes (toujours exécuté, ordre inverse), jobs PostgreSQL (`QUEUED/RUNNING/SUCCEEDED/FAILED/CANCELED/UNKNOWN`), annulation coopérative entre étapes, suivi par interrogation, reprise au démarrage, planification non perturbante (`everyHours`), refus pendant le verrouillage d'urgence. Non livré : étape documents, SSE, lancement par les référents, alertes e-mail, reprise sur étape (retry).
