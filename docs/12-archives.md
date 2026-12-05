# Archives et destinations

## Formats et chiffrement
ZIP pour documents, TAR.GZ pour exports techniques (préserver métadonnées Unix pertinentes). Format et chiffrement configurables par recette : aucun, clé automatique, destinataire/clé personnalisé. Les archives sensibles non chiffrées doivent être clairement signalées ; droits, protection du stockage et transfert TLS restent requis. Choix cryptographique standard documenté, pas de crypto maison ; procédure de récupération de clé accessible au référent habilité à définir avant production. Les sauvegardes complètes du Relais restent toujours chiffrées.

## Destinations
Côté agent, console, S3, externe via Rclone (Drive/SFTP etc.). Plusieurs destinations par recette, transferts directs depuis agent lorsque possible, streaming et reprise ; secrets du stockage utilisés par agent restent locaux. Administration centralisée des références, test lecture/écriture/disponibilité. Bibliothèque globale filtrée par ACL et accessible depuis dossier. Métadonnées : nom, dossier, recette/version, auteur, date, taille, format, chiffrement, SHA256, copies, dernière vérification, expiration, statut, protection. État par copie ; échec partiel explicite.

## Conservation et intégrité
Durée/quantité/espace/combinaison/illimitée, protection manuelle admin, nettoyage automatique suspendu en continuité. Référents jamais de suppression. Limites espace minimal, taille maximale, quota archives, estimation, refus si risque saturation, nettoyage temporaires incomplets. Contrôler présence, taille, hash, structure et déchiffrement si possible ; après transfert et périodiquement ou manuellement. Intégrité != restauration testée. Ne jamais présenter archive partielle comme complète.

## Récupération et partage
Téléchargement HTTP reprenable, transfert vers destination autorisée, copie existante. Partage externe par lien temporaire révocable, limité à une archive, TTL configurable, OTP avant création ; données clients : partage explicitement activé par admin. Révocation à perte de droits, désactivation/maintenance/verrouillage ; copies téléchargées non révocables. Pas de lien permanent de fichier. Vérifier ACL à chaque requête Range et flux lorsque possible.

## Structure technique
README.md, manifest.json (versions, ressources, date), checksums.sha256, database/backup.sql, application/source.tar.gz, docker/compose.yml, volumes/, configuration/env.template, documentation/installation.md et restauration.md. Seulement composants configurés. Ne pas inclure secrets par défaut ; filtrer Compose, logs, Git et env. Export technique distinct du dossier de continuité avec contacts/directives/contrats. Archives exploitables hors Relais.

## Acceptation
Archive corrompue, transferts partiels, reprise, TTL, révocation, ACL, nettoyage suspendu, quota, protection, restauration de fixture et absence de fuite de données entre racines.
