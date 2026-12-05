# Modèle de données conceptuel

Ce schéma est une proposition logique à traduire en Prisma et contraintes SQL ; les types exacts, indexes et migrations restent à implémenter. Identifiants opaques, dates UTC, références FK, transactions sur transitions et ACL.

| Entité | Attributs / relations principaux |
|---|---|
| Owner | singleton, email, nom, hash, TOTP chiffré, setupComplete |
| Passkey / RecoveryCode / Session | owner ou trusted user, credential public, hash codes, dates, révocation |
| TrustedUser / TrustedEmail / AccessToken | profil, plusieurs emails vérifiés uniques par personne, token hash par adresse, révocation |
| Folder | parentId nullable, template immuable, nom, description, icône, ordre, instructions, priorité, lastVerifiedAt, config versionnée |
| RootGrant | trustedUserId + rootFolderId unique ; racine uniquement |
| Contact / FolderContact | identité, coordonnées, association/rôle/priorité |
| Procedure / Document / FileSource | folderId, Markdown, version, stockage interne chiffré ou agent/resourceId |
| Agent / AgentIdentity / Resource | identité, version, heartbeat, ressources déclarées, capacités, dépendances |
| Recipe / RecipeVersion / RecipeStep | folderId, paramètres typés, ordre, erreur/finalisation, disruption |
| Schedule / Job / Execution / StepExecution | version recette, agent, acteur, état, lease, retry, progression, logs |
| StorageDestination / Archive / ArchiveCopy / ShareLink | références, format, hash, taille, rétention, statut, TTL/révocation |
| TaskDefinition / TaskDependency | folderId, ordre, priorité, échéance, responsable, recette |
| Activation / TaskInstance / TaskComment / TaskHistory | cycle, état, auteur, historique distinct par activation |
| ContinuityState / ConfirmationToken | singleton état réel, échéances, version, token hash lié cycle |
| NotificationTemplate / Outbox / Delivery | modèle versionné, contexte, destinataire, état, retry |
| Simulation / SimulationEvent | contexte isolé, allowlist test, horloge et états fictifs |
| AuditEvent / HealthCheck / Alert / Backup | audit, santé, sauvegardes, copies et intégrité |

## Invariants
Pas de cycles dossier/tâches ; aucune ACL descendant ; racine résolue côté serveur. Les enfants n'ont aucun droit propre. Token non expirant mais conditionné plan et révocation. Les données simulation ne peuvent pas référencer une exécution réelle. Secrets techniques référencés uniquement. Versions recette immuables après lancement. Un seul plan actif, historique des activations. Ressources et archives reliées au dossier propriétaire ; partage contrôlé, pas de fuite par agrégats. Déplacement atomique avec aperçu droits. Modèle des templates en tables dédiées ou JSON validé/versionné selon besoin.

> Implémentation (lot 3) : voir [ADR 0016](adr/0016-dossiers-acl-documents.md) et les routes de `docs/20-api.md`.
> Implémentation (lot 4) : voir [ADR 0017](adr/0017-continuite-notifications-simulation.md) et les routes de `docs/20-api.md`.
> Lot 4 : `ContinuitySettings` (singleton), `Activation`, `ConfirmationToken`, `NotificationTemplate`, `Outbox` (une ligne par destinataire, clé d'idempotence), `TestAddress`, `Simulation`, `SimulationEvent` ; `CHECK` SQL d'isolation.
> Lot 6 : `AgentAuthority` (singleton : autorité et certificat serveur, clés scellées), `Agent` (nom, empreinte du certificat, version, protocole, battement, santé, révocation), `AgentEnrollment` (hash HMAC du jeton, expiration, consommation), `AgentResource` (ressource déclarée par le battement, jamais de chemin), `FileSource` (dossier, agent, ressource, sous-chemin relatif). Invariants : une source ne référence qu'une ressource déclarée ; supprimer un agent supprime ses sources ; aucun chemin absolu en base. Voir [ADR 0019](adr/0019-agents-sources-fichiers.md).
