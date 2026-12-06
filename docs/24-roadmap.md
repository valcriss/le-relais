# Roadmap et critères de passage

Ordre de développement proposé, sans estimation calendaire. Chaque lot comprend tests et documentation ; pas de report des contrôles de sécurité au dernier lot.

| Lot | Livrables | Critère de passage |
|---|---|---|
| 0 Initialisation | Monorepo, versions, Compose, Make, CI, ADR | Build et suites de base reproductibles |
| 1 Socle visuel | Tokens, Storybook, prototype fictif, 10 écrans | Validation direction Confluence et thèmes |
| 2 Sécurité | Setup, MFA, Passkeys, sessions, secrets, audit | Tests auth et récupération, aucune inscription publique |
| 3 Dossiers | 10 templates, arbre, ACL, docs, contacts, stockage interne | Tests droits racine et déplacement, aperçu |
| 4 Continuité | Horloge, scheduler, emails, test délivrabilité, simulation | Cycle complet simulé sans effet réel |
| 5 Référents | Liens, OTP ciblé, dashboard, tâches, exports documentaires | Parcours et refus API, révocation |
| 6 Agents | Go Docker/binaire, enrôlement, mTLS, sources, galerie, santé | Politique locale et tests réels isolés (**livré** ; inventaire Docker et opérations : lot 7) |
| 7 Recettes | Éditeur, opérations, jobs, archives, destinations, planification | Export/restauration fixture, finalisation et partage sûrs (**tranche livrée** : fichiers + commandes, archives locales, partage ; voir ADR 0020 pour les points ouverts) |
| 8 Pérennité | Backup/restore, CLI, supervision, maintenance, récupération | Restauration complète hors serveur initial (**tranche livrée** : sauvegarde locale chiffrée, restauration sûre testée sur base vidée et autres dossiers, CLI, santé, maintenance ; ADR 0021 pour les points ouverts : destinations distantes, alertes, récupération hors ligne) |
| 9 Qualification | Sécurité, résilience, accessibilité, restauration et exercice | CI verte, vérifications réelles admin, aucune fuite (**tranche 1 livrée** : refus par défaut vérifié sur toutes les routes, aucun secret dans les journaux, restauration sur seconde base, SBOM ; **non qualifié** : voir [26](26-qualification.md) et ADR 0022) |

## Décisions d'implémentation ouvertes
Versions exactes, schémas OpenAPI/Prisma, bibliothèque file PostgreSQL, format crypto et rotation, stratégie de réexpédition des liens hashés, TTL des OTP et confirmations, récupération hors ligne et autorité habilitée, révocations après restauration, protocole agent et médiateur Docker, cohérence des dumps par service, stockage et domaine d'hébergement indépendant, rétention des logs et artefacts, seuils de supervision. Promotion d'un descendant en racine et sémantique Sans suite dans dépendances : propositions à confirmer. Le logo final reste à réaliser. Les paramètres proposés par défaut sont configurables et ne constituent pas une contrainte métier figée.

## Go/no-go avant production
Configurer et vérifier contacts, adresses de test séparées, SMTP et réception réelle (spam), Bitwarden et récupération indépendante, copies externes, clés, recettes et restaurations. Tester activation et révocation isolées, panne SMTP/console/agent, restauration ancienne. Vérifier habilitations et données clients. Ne pas armer le plan tant que le dispositif n'est pas qualifié ; mécanisme d'armement explicite à spécifier. Aucune garantie absolue de délivrabilité ni de disponibilité. Ne pas stocker d'identifiants de production dans le dépôt.
