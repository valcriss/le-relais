# Sauvegarde et restauration du Relais

## Périmètre
DB, dossiers/templates/ACL, contacts, messages, documents internes, recettes, config agents, SMTP et stockage chiffrés, historique, plan et sécurité, métadonnées archives. Archives techniques volumineuses facultatives ; sources distantes non incluses. Sauvegarde cohérente DB/fichiers, chiffrement obligatoire, clé récupération indépendante (Bitwarden + copie de secours), clé de déchiffrement de l'archive jamais dedans. Prévoir clés nécessaires pour déchiffrer documents et config restaurés, protégées dans enveloppe dédiée ou procédure externe.

## Modes
Manuel, automatique configurable (quotidien proposé), préventif avant migration. Rétention quotidienne/hebdo/mensuelle configurable, suspendue après activation. Destinations locales, S3, Rclone, SFTP multiples ; avertissement si aucune copie indépendante. Contrôle fraîcheur, hash, disponibilité, lisibilité si clé accessible, alertes admin. Format ouvert documenté : manifest, checksums, database/backup.sql, storage/documents, configuration/settings.json, deployment/compose.yml et env.template, documentation/restoration.md et README. Aucun secret clair dans fichiers de déploiement.

## Restauration
Assistant initial protégé SETUP_TOKEN : nouvelle installation ou restauration, vérification clé/version/intégrité, import atomique ou échec sans activation. CLI admin `relais backup create|list|verify|restore|export-documentation` (contrats précis à implémenter). Restauration toujours en mode sécurisé : scheduler, notifications, sessions, liens référents et agents bloqués avant accès externe. Examiner plan, ACL, liens révoqués, agents, état ancien ; validation humaine habilitée avant reprise. Prévoir récupération hors ligne sans compte admin courant et réenrôlement WebAuthn si domaine change. L'autorité de récupération et registre de révocations hors sauvegarde restent à concevoir ; en cas de doute régénérer liens/identités, jamais réactiver aveuglément. Aucun email automatique au démarrage restauré.

## Export documentaire indépendant
HTML, PDF, Markdown, JSON, ZIP ; lisible hors application après déchiffrement, exclusion secrets/identifiants/liens. ACL respectées pour export référent. Test restauration complète dans Compose éphémère, vérification Playwright, mauvaise clé, corruption, migration, documents/ACL/agents, ancien plan, zéro email réel. Test périodique de restauration distinct de contrôle hash.

## Implémentation (lot 8, ADR 0021 proposé)
Livré : archive locale chiffrée `.rlb` (AES-256-GCM par blocs, clé de sauvegarde indépendante, ni clé principale ni clé de sauvegarde dans le fichier), CLI `relais backup create|list|verify|restore|decrypt` (restauration console arrêtée, `--dry-run`, `--replace` avec sauvegarde `pre-restore`, `--yes`), restauration atomique en **mode sécurisé** (aucun e-mail, sessions non restaurées, agents et référents bloqués jusqu'à validation par l'administrateur), sauvegarde automatique et rétention quotidienne/hebdomadaire/mensuelle, page « Système ». Format : `manifest.json`, `checksums.sha256`, `database/<Table>.ndjson`, `storage/<uuid>.enc`, `README.md` (sans `pg_dump` ni fichiers de déploiement).

**Non livré** : destinations S3/Rclone/SFTP et copie indépendante, `export-documentation`, restauration depuis l'assistant d'installation, suivi des tests de restauration périodiques, récupération hors ligne, registre de révocations, migration d'une sauvegarde ancienne (schéma identique exigé).
