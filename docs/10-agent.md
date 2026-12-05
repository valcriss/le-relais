# Agent technique Go

## Déploiement et identité
Multi-agents dès V1. Binaire Linux autonome et image Docker ; pas de DB externe. Connexion sortante HTTPS/mTLS, aucun port entrant public. Enrôlement par token à usage unique (24h proposé), échange contre identité/certificat individuel, clé privée locale protégée ; rotation et révocation. Agent récupère les tâches, remonte progression, logs filtrés et heartbeat (30s proposé), reconnexion automatique. Version et compatibilité contrôlées ; mise à jour manuelle Docker/binaire, jamais distante automatique.

## Ressources et opérations
Déclaration manuelle uniquement. Inventaire des conteneurs, stacks Compose, volumes et réseaux explicitement déclarés, état/logs, CPU/mémoire/disques, métriques de base. Fichiers et répertoires autorisés, miniatures, médias, MySQL/MariaDB, PostgreSQL, SQLite, volumes, Compose, métadonnées filtrées, Git local. Démarrage, arrêt, redémarrage de conteneurs et stacks autorisés uniquement dans recettes explicites. Pas de suppression, mise à jour d'image, SSH, terminal ni exécution libre. Scripts préinstallés, liste blanche locale, aucun argument arbitraire ni édition web. Secrets BDD, stockage, fichiers env autorisés exclusivement côté agent, références non secrètes en console. Comptes DB dédiés aux exports.

## Frontière de sécurité
L'agent valide localement identifiants de ressources, action et paramètres contre politique immuable depuis console non privilégiée. Montage minimal en lecture seule lorsque possible. Socket Docker brut privilégié même monté ro : utiliser médiateur local à opérations et ressources strictement limitées ; aucune route générique exec/create/mount. Scripts immuables par identité agent, utilisateur dédié, environnement filtré, timeout, chemins confinés. Aucun chemin arbitraire reçu de la console. Autoriser les opérations par identifiant stable, vérifier identité, expiration, intégrité, nonce/idempotence et état des tâches ; conception exacte du protocole à documenter avant implémentation. Refuser les appels simulés. Journaux locaux et centralisés sans secrets. Les ressources partagées déclarent dépendances ; empêcher arrêt non autorisé affectant autre service.

## Résilience
Persister localement opérations et finalisations, reprise après crash sans rejouer aveuglément une opération disruptive, état inconnu à réconcilier. Heartbeat et alertes, limites disque/concurrence, versions incompatibles bloquées. Tests réels sur Docker isolé et tests de contournement de la liste blanche, rejeu, révocation, symlink, crash et ressources partagées.
