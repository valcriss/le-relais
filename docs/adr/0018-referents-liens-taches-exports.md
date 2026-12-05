# ADR 0018 — Personnes de confiance, liens d'accès, tâches et exports (lot 5)

Statut : **proposé** — les règles marquées « à valider » attendent la décision du propriétaire.

## Décisions techniques
- **Un lien par adresse vérifiée.** L'adresse est vérifiée par un code à 6 chiffres (15 min, 5 essais, 5 adresses au plus par personne) saisi par l'administrateur ; la vérification crée le lien (jeton 256 bits). La base garde un **hash HMAC** du jeton (recherche) et une **copie scellée par le trousseau** (`access-link:<id adresse>`) afin de renvoyer le **même** lien à chaque activation sans le journaliser ni l'afficher à l'administrateur. Le lien est permanent, révocable, régénérable.
- **Échange jeton → session** (`POST /referent/exchange`, public, débit limité, origine contrôlée) : exige plan `CONTINUITY_ACTIVE`, pas de maintenance ni verrouillage, lien non révoqué. Session liée à **l'activation en cours** : une reprise de contrôle ou une nouvelle activation tue les sessions précédentes. 24 h maximum, 60 min d'inactivité, révocation immédiate (déconnexion, administration, régénération/retrait d'adresse, verrouillage). Cookie `relais_referent` (`__Host-` si Secure) HttpOnly, SameSite Strict, `no-store`, `Referrer-Policy: no-referrer`. CSRF dérivé du jeton de session. Cookies administrateur et référent sont indépendants (usage croisé = 401). Côté SPA, le jeton vit dans le **fragment** `#t=`, effacé de la barre d'adresse à la lecture ; seule l'action explicite crée la session (un scanner de liens n'a aucun effet).
- **Droits** : réutilisation exacte des services de dossiers avec un sujet `trusted` (liste filtrée en SQL, 404 anti-divulgation, documents déchiffrés à la volée avec Range). Notes des contacts jamais exposées ; contenu des autres racines jamais nommé, y compris les prérequis de tâches (seulement comptés). Droits revérifiés à chaque requête (retrait immédiat).
- **Code à usage unique** (action `export`) : 6 chiffres envoyés directement à l'adresse de la session (10 min, 5 essais, 30 s entre deux envois), haché et lié à session + action ; après vérification, une autorisation à usage unique (10 min) est consommée atomiquement par l'export. Les droits sont contrôlés **avant** la consommation.
- **Export documentaire** : archive ZIP « stockée » écrite sans dépendance (`zlib.crc32`), `index.html` + par dossier `instructions.md`, `index.html` (CSP, contenu échappé) et documents lus via le service de documents (ACL + audit). Aucun lien, jeton, note de contact ni dossier non autorisé. Limite `RELAIS_MAX_EXPORT_MB` (256, 1–2048) → 413. Pas de PDF.
- **Tâches** : définitions par dossier (priorité, échéance relative `dueAfterDays`, responsable, prérequis acycliques y compris entre dossiers, verrou consultatif `4203004`) ; **instances par activation** créées dans la transaction d'activation (port `ActivationHook`), historique des activations conservé. États `TODO / IN_PROGRESS / WAITING / BLOCKED / DONE / DROPPED` ; `IN_PROGRESS` et `DONE` exigent tous les prérequis `DONE`. Les référents changent l'état, commentent et créent des tâches complémentaires (200 par dossier et activation, sans fichier) ; les tâches d'origine leur sont immuables.
- **Destinataires réels** : toutes les adresses de personnes de confiance sont des destinataires réels (`ReferentDirectory.known()`) : une adresse de test ou de simulation ne peut jamais en être une. Les simulations reçoivent un faux lien `/simulation/acces#exemple-fictif`, jamais un vrai.
- **Prénom par défaut** : premier mot du nom affiché, modifiable.

## Règles à valider par le propriétaire
1. **Copie scellée du jeton** (au lieu d'une rotation à chaque envoi) : compromission de la clé principale + de la base = liens exploitables ; alternative : régénérer le lien à chaque activation.
2. **Vérification de l'adresse** par un code que l'administrateur saisit (la personne n'a pas encore d'accès).
3. **OTP seulement pour l'export** ; les autres actions sensibles (arrêt/redémarrage, base de données, partage externe) arrivent avec les lots 6–7.
4. **Pas d'export PDF** (aucune dépendance ajoutée).
5. **« Sans suite » ne satisfait pas un prérequis.**
6. Visibilité aux référents : références Bitwarden et configuration des dossiers, annuaire (personnes ayant choisi de partager), noms des auteurs d'événements de tâche.
7. Notifications de tâches (attribution, échéance), association aux recettes et compteurs d'archives du tableau de bord : lots suivants.
8. L'administrateur ne modifie pas l'état d'une instance de tâche.

## Migration
`20261208090000_referents_liens_taches` : **sauvegarde préalable obligatoire** ; retour arrière = restauration de la sauvegarde (tables nouvelles autonomes ; ajout de colonnes à `TrustedUser` avec reprise du prénom depuis le nom affiché).

## Tests
Unitaires (cycles de dépendances, ZIP) ; intégration sur PostgreSQL de test (75 cas : adresses, liens, sessions, CSRF, refus anonymes sur toutes les routes, ACL, notes, OTP et export, tâches et dépendances, isolation des simulations) ; couverture 100 % lignes et branches sur `access.service`, `trusted.service`, `directory`, `domain/tasks` ; composants Angular ; E2E Playwright `tests/e2e/referents.journey.spec.ts` (activation par l'horloge de test, liens lus dans Mailpit, ACL, export, révocation).
