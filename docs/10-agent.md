# Agent technique Go

## Déploiement et identité
Multi-agents dès V1. Binaire Linux autonome et image Docker ; pas de DB externe. Connexion sortante HTTPS/mTLS, aucun port entrant public. Enrôlement par token à usage unique (24h proposé), échange contre identité/certificat individuel, clé privée locale protégée ; rotation et révocation. Agent récupère les tâches, remonte progression, logs filtrés et heartbeat (30s proposé), reconnexion automatique. Version et compatibilité contrôlées ; mise à jour manuelle Docker/binaire, jamais distante automatique.

## Ressources et opérations
Déclaration manuelle uniquement. Inventaire des conteneurs, stacks Compose, volumes et réseaux explicitement déclarés, état/logs, CPU/mémoire/disques, métriques de base. Fichiers et répertoires autorisés, miniatures, médias, MySQL/MariaDB, PostgreSQL, SQLite, volumes, Compose, métadonnées filtrées, Git local. Démarrage, arrêt, redémarrage de conteneurs et stacks autorisés uniquement dans recettes explicites. Pas de suppression, mise à jour d'image, SSH, terminal ni exécution libre. Scripts préinstallés, liste blanche locale, aucun argument arbitraire ni édition web. Secrets BDD, stockage, fichiers env autorisés exclusivement côté agent, références non secrètes en console. Comptes DB dédiés aux exports.

## Frontière de sécurité
L'agent valide localement identifiants de ressources, action et paramètres contre politique immuable depuis console non privilégiée. Montage minimal en lecture seule lorsque possible. Socket Docker brut privilégié même monté ro : utiliser médiateur local à opérations et ressources strictement limitées ; aucune route générique exec/create/mount. Scripts immuables par identité agent, utilisateur dédié, environnement filtré, timeout, chemins confinés. Aucun chemin arbitraire reçu de la console. Autoriser les opérations par identifiant stable, vérifier identité, expiration, intégrité, nonce/idempotence et état des tâches ; conception exacte du protocole à documenter avant implémentation. Refuser les appels simulés. Journaux locaux et centralisés sans secrets. Les ressources partagées déclarent dépendances ; empêcher arrêt non autorisé affectant autre service.

## Résilience
Persister localement opérations et finalisations, reprise après crash sans rejouer aveuglément une opération disruptive, état inconnu à réconcilier. Heartbeat et alertes, limites disque/concurrence, versions incompatibles bloquées. Tests réels sur Docker isolé et tests de contournement de la liste blanche, rejeu, révocation, symlink, crash et ressources partagées.

## Implémentation (lot 6, ADR 0019 proposé)
Livré : agent Go (`apps/agent`, bibliothèque standard seule), enrôlement par jeton à usage unique et autorité interne épinglée, mTLS (TLS 1.3, certificat client 90 jours renouvelé à la demande de la console, révocation immédiate), battement de cœur (30 s, hors ligne après 90 s), politique locale immuable `policy.json`, ressources `files`, opérations en lecture seule `fs.list`, `fs.read` (plage) et `fs.thumb`. **Non livré (lot 7)** : inventaire Docker, démarrage/arrêt, bases de données, scripts, jobs de recettes.

Commandes : `relais-agent enroll --console <url> --ca-sha256 <empreinte> --token-file <fichier>` puis `relais-agent run` (ou `run` seul avec `RELAIS_AGENT_CONSOLE_URL`, `RELAIS_AGENT_CA_SHA256`, `RELAIS_AGENT_TOKEN_FILE`), `healthcheck`, `version`. Répertoire d'état (`RELAIS_AGENT_STATE_DIR`, `/var/lib/relais-agent`) : identité (clé privée en 0600), autorité, témoin de santé. Politique : `RELAIS_AGENT_POLICY` (`/etc/relais-agent/policy.json`), montée en lecture seule.

```json
{ "resources": [ { "id": "photos", "kind": "files", "label": "Photos de famille", "root": "/data/photos" } ] }
```

Exemple Docker (réseau sortant seulement, aucun port publié, racine montée en lecture seule) :

```yaml
services:
  relais-agent:
    image: ghcr.io/valcriss/le-relais-agent:${RELAIS_VERSION}
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    environment:
      RELAIS_AGENT_CONSOLE_URL: https://relais.exemple.test:8443
      RELAIS_AGENT_CA_SHA256: <empreinte affichée par la console>
      RELAIS_AGENT_TOKEN_FILE: /run/secrets/relais_agent_token
    volumes:
      - relais-agent-state:/var/lib/relais-agent
      - ./policy.json:/etc/relais-agent/policy.json:ro
      - /srv/photos:/data/photos:ro
    secrets: [relais_agent_token]
```
Le jeton n'est utile qu'au premier démarrage (usage unique, 24 h) : retirer le secret ensuite. Le fichier de politique et les montages restent sous le contrôle exclusif de l'administrateur du serveur.

## Opérations et commandes (lot 7, ADR 0020 proposé)
L'agent accepte `fs.pack`, `cmd.run`, `pack.build`, `stage.read`, `stage.clean`, `dest.put`, `dest.verify` et `dest.delete`. Une commande est désignée par son **identifiant** dans `commands[]` de `policy.json` (`argv` fixe, `env`, `timeoutSec`, `output`, `disruptive`) ; la console n'envoie jamais d'argument. Exemple :

```json
{
  "resources": [
    { "id": "docs", "kind": "files", "label": "Documents", "root": "/srv/docs" },
    { "id": "coffre", "kind": "archives", "label": "Coffre local", "root": "/srv/coffre" }
  ],
  "commands": [
    { "id": "dump-db", "label": "Export PostgreSQL", "argv": ["/usr/bin/pg_dump", "-Fc", "app"], "timeoutSec": 600, "output": "stdout" },
    { "id": "stop-app", "label": "Arrêt de l'application", "argv": ["/usr/bin/systemctl", "stop", "app"], "disruptive": true },
    { "id": "start-app", "label": "Démarrage de l'application", "argv": ["/usr/bin/systemctl", "start", "app"] }
  ]
}
```

Le staging est dans `<état>/staging/<job>` ; `relais-agent decrypt --key-file <clé> <entrée> <sortie>` déchiffre une archive sans jamais écraser. L'image distroless ne contient aucun outil : prévoir une image dérivée ou l'agent sur l'hôte pour les commandes.
