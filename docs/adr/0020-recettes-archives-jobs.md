# ADR 0020 — Recettes, jobs, archives, destinations et partage (lot 7)

Statut : **proposé** — les règles marquées « à valider » attendent la décision du propriétaire. Complète les ADR [0008](0008-agent.md) et [0019](0019-agents-sources-fichiers.md).

## Périmètre livré (tranche verticale sûre)
Recettes versionnées et éditeur ; étapes **fichiers** (tar.gz) et **commandes préautorisées** ; assemblage (README, manifeste, empreintes, chiffrement AES-256-GCM optionnel) ; jobs persistés dans PostgreSQL (finalisation, annulation coopérative, suivi par interrogation) ; archives, destinations locales à l'agent, contrôle d'intégrité, rétention, liens de partage temporaires ; planification **non perturbante**.

**Non livré (points ouverts)** : destinations S3 / Rclone / SFTP, médiateur et inventaire Docker, SSE, étape « documents », alertes e-mail administrateur, lancement et lecture par les référents, destinations locales à la console, interruption d'une opération déjà confiée à l'agent (l'annulation agit entre deux étapes), page publique de partage dans l'interface (le lien pointe directement vers l'API).

## Décisions techniques
- **Aucune commande libre.** Une commande est un identifiant déclaré dans la **politique locale** de l'agent (`commands[]` : `argv` fixe, environnement minimal, délai, sortie `stdout` ou fichier). La console ne transmet que l'identifiant : ni argument, ni shell, ni variable. Une commande `disruptive` impose, dans la recette, une commande de **rétablissement** distincte et non perturbante.
- **Rétablissement garanti.** Le rétablissement est empilé **avant** l'exécution de la commande perturbante et toujours exécuté en ordre inverse à la finalisation (succès, échec, annulation, redémarrage). Un rétablissement en échec donne `undo_failed` et l'événement d'audit `job.undo_failed`. Le staging de l'agent (`<état>/staging/<job>`) est nettoyé ensuite.
- **Moteur dans le processus API.** Le courtier d'agents est en mémoire (ADR 0019) : moteur et planificateur tournent donc dans `server.ts`, pas dans le worker. Un job par agent à la fois. Au démarrage, `recover()` marque `UNKNOWN` (`console_restarted`) les jobs inachevés puis rejoue rétablissements et nettoyage. Les ordres ont une durée de vie de 5 min au plus (l'agent refuse davantage de 10 min) ; l'attente du résultat peut durer des heures.
- **Métadonnées de résultat.** La limite des métadonnées en en-tête passe de 8 à 12 Ko (le résultat d'assemblage est plus riche que ceux du lot 6 ; Node refuse 16 Ko d'en-têtes au total).
- **Archive.** `README.md`, `manifest.json` (sans chemin source absolu), `checksums.sha256`, `files/N-<ressource>.tar.gz`, `commands/N-<id>.out`. Chiffrement `RELAISENC1` (AES-256-GCM par blocs) avec une clé aléatoire de 32 octets **scellée par le trousseau**, exportable par une route sensible (ré-authentification). Restauration hors console : `relais-agent decrypt --key-file <clé> <archive.enc> <sortie>` puis `tar -xzf`.
- **Dépôt.** Écriture atomique sans écrasement sur une ressource `archives` de la politique locale, puis relecture et empreinte. Dépôt partiel : `deposit_failed`, l'archive et ses copies valides sont conservées ; zéro copie : archive supprimée.
- **Rétention.** `keepLast` par recette ; les archives protégées ne sont jamais supprimées ; suspendue pendant la continuité active (audit `retention.suspended`).
- **Planification.** `everyHours` seulement pour une recette non perturbante ; lancements manuels et planifiés refusés pendant le verrouillage d'urgence (`locked_down`).
- **Partage.** Jeton de 256 bits montré une fois, seule son empreinte est conservée ; durée ≤ 72 h, ≤ 10 téléchargements, révocable ; toute erreur répond 404 ; compteur consommé au début du téléchargement et rendu en cas d'échec. Création exige l'administrateur, une ré-authentification récente et une recette autorisant le partage.
- **Droits.** Toutes les routes d'administration exigent une session complète et le contrôle d'origine ; clé, téléchargement, partage et suppression exigent en plus une ré-authentification récente. Le téléchargement audité ignore la sonde `bytes=0-0` de l'interface.

## Dépendances ajoutées
Aucune (backend, frontend et agent Go : bibliothèque standard / dépendances existantes).

## Règles à valider par le propriétaire
1. **Annulation entre deux étapes** : une commande déjà confiée à l'agent n'est pas interrompue.
2. **Une seule exécution par agent à la fois** ; les suivantes sont refusées (409), jamais mises en file.
3. **Partage** : durée maximale 72 h et 10 téléchargements ; lien direct vers l'API faute de page publique.
4. **Image distroless** : l'agent ne contient aucun outil (`pg_dump`, `tar` externe…). Les commandes de la politique exigent une image personnalisée ou un agent installé sur l'hôte.
5. **Clé d'archive scellée par la clé principale** : sa perte rend les archives chiffrées illisibles ; l'exporter et la conserver hors de la console.

## Migration
`20261210090000_recettes_archives` : **sauvegarde préalable obligatoire** ; tables nouvelles (`Destination`, `Recipe`, `RecipeVersion`, `Job`, `JobStep`, `Archive`, `ArchiveCopy`, `ShareLink`) ; retour arrière = restauration de la sauvegarde.

## Tests
Go : `ops` (seuil 90 %), `runner`, `cmd/agent` ; backend : intégration sur PostgreSQL de test avec faux agent déterministe (échec, annulation, redémarrage, verrouillage, refus d'accès) et **binaire Go réel** (export, déchiffrement, extraction, empreintes) ; Angular : API, recettes, archives, destinations ; E2E Playwright avec agent réel, commande de fixture et coffre local synthétiques.
