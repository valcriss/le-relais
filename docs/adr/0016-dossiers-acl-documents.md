# ADR 0016 — Dossiers, ACL de racine, contacts, procédures et documents chiffrés (lot 3)

Statut : **proposé** — les règles marquées « à valider » attendent la décision du propriétaire.

## Décisions techniques
- **Arbre** : table `Folder` (`parentId`, `position`, `version`, `config` JSON validé par le modèle, `bitwardenRefs` = références seulement). Profondeur maximale 20. Toute modification de l'arbre prend un verrou consultatif (`4203001`) ; un déclencheur SQL (`Folder_tree_guard`) refuse en base les cycles, le changement de modèle et le déplacement d'une racine qui porte encore des droits — défense en profondeur derrière les contrôles applicatifs.
- **Modèles** : dix modèles intégrés au code et versionnés avec lui (ADR 0007), sans éditeur ; un modèle ne change jamais après création. Les champs liés à l'agent, aux recettes et aux sources distantes arrivent avec les lots 6 et 7. Les champs inconnus sont refusés.
- **Droits (ADR 0003)** : `RootGrant` ne peut cibler qu'une racine (déclencheur `RootGrant_root_only` + 409 `not_a_root`). La racine d'un dossier est calculée par une requête récursive ; la lecture est refusée par défaut (404 indiscernable de l'absence) et le filtrage des listes et de la recherche se fait **en SQL**, jamais après coup.
- **Déplacement** : aperçu (`move-preview`) puis validation. Tout changement qui retire un accès impose la confirmation explicite (`confirmLosses`) **et** une réauthentification récente. Une racine déplacée sous une autre perd ses droits propres. Réordonner des racines ne change aucun droit. Deux déplacements concurrents qui formeraient un cycle : un seul aboutit (verrou).
- **Documents** : fichiers chiffrés au repos (format `RLF1`, blocs de 64 Kio AES-256-GCM, clé par fichier dérivée par HKDF de la clé principale, données authentifiées `id:index:final` : toute altération ou troncature est détectée). Écriture dans un fichier `.part` puis renommage. Type MIME déduit **côté serveur** (extension + octets de signature), jamais du client ; seuls les types sûrs sont prévisualisables ; contenu servi avec `nosniff`, CSP `default-src 'none'` et nom de fichier assaini. Dépôt par flux binaire brut (parseur Fastify dédié, aucune dépendance ajoutée) ; limites `RELAIS_MAX_UPLOAD_MB` (100) et `RELAIS_STORAGE_DIR` (`/var/lib/relais/files`, volume `relais-files` à sauvegarder **avec** la base).
- **Contacts** : annuaire global ; un contact n'est exposé qu'au travers d'un dossier autorisé.
- **Markdown** : `marked` 18.4.0 (frontend) avec rendu personnalisé : HTML brut échappé, images transformées en liens, liens `rel="noopener"` ; Angular assainit en plus les URL. Chargé à la demande hors du bundle initial.
- **Débit** : limite globale configurable `RELAIS_API_RATE_LIMIT` (300/min/IP par défaut, inchangé en production) pour permettre les parcours E2E.
- **Atterrissage** : après connexion, `/dossiers` (et non plus le centre de sécurité).

## Règles à valider par le propriétaire
1. **Promotion d'un sous-dossier en racine** : proposition conservatrice, aucun droit implicite n'est créé (personne n'y a accès tant que le propriétaire ne l'a pas décidé).
2. **Personne de confiance** : profil minimal (nom affiché, libellé) avant le lot 5 ; adresses, liens d'accès et OTP arrivent avec les référents.
3. **Notes d'un contact** : exposition aux référents non décidée (aujourd'hui, jamais exposées).
4. **Seuils de réauthentification** des suppressions et changements de droits (réutilisation des 10 minutes du lot 2).
5. Suppression d'un dossier : définitive, avec ses documents, procédures et associations (pas de corbeille).

## Tests
Intégration sur PostgreSQL de test (refus d'accès, anti-divulgation, cycles concurrents, déclencheurs, chiffrement, Range, altération), 100 % lignes et branches sur les trois services de droits, composants Angular, E2E Playwright (`tests/e2e/folders.journey.spec.ts`) avec fixtures synthétiques.
