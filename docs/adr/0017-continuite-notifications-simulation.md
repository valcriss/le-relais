# ADR 0017 — Continuité, notifications, délivrabilité et simulation isolée (lot 4)

Statut : **proposé** — les règles marquées « à valider » attendent la décision du propriétaire.

## Décisions techniques
- **Moteur de cycle unique** : une fonction pure (`domain/cycle.ts`) décide de l'action due (état, échéance, réglages) ; le plan réel et la simulation l'emploient à l'identique, sur leurs propres lignes. États : `STANDBY → AWAITING_CONFIRMATION → REMINDER_1 → REMINDER_2 → CONTINUITY_ACTIVE` ; un envoi par évaluation (jamais de rattrapage en rafale après une longue interruption).
- **L'état n'avance qu'à l'acceptation SMTP** : un échec ne compte pas comme demande réussie ; l'échéance suivante part de la date d'envoi **effective**, à l'heure d'envoi du fuseau du plan (calcul sûr aux changements d'heure).
- **Outbox persistante** : une ligne par destinataire, clé d'idempotence unique, statuts `PENDING/SENDING/ACCEPTED/FAILED/DEAD/CANCELLED`, reprise avec backoff (1, 5, 15, 60, 240, 720 min, 7 tentatives), verrouillage `FOR UPDATE SKIP LOCKED`, reprise des envois restés en cours après 10 min. Risque résiduel documenté : une panne de base **après** l'acceptation SMTP peut provoquer un second envoi (SMTP ne garantit pas l'exactement-une-fois).
- **Activation atomique** (verrou consultatif `4203002`) : ligne `Activation` unique active (index partiel), jetons révoqués, envois en attente annulés, avis aux référents mis en file. La confirmation par jeton ou manuelle remet le cycle à zéro (nouveau `cycleId`, anciens jetons et envois annulés) ; après activation elle est refusée (409 `continuity_active`) : seule la **reprise de contrôle** (réauthentification) revient en veille.
- **Jetons de confirmation** : 32 octets aléatoires, stockés hachés (HMAC du trousseau), usage unique, liés au cycle ; le jeton voyage dans le **fragment** de l'URL (`#t=`), jamais envoyé ni journalisé ; GET ne change rien, seul le POST confirme. Les jetons réels et de simulation sont mutuellement inutilisables (SIM-010), y compris par contrainte SQL.
- **Trois routes d'envoi, choisies uniquement d'après la ligne d'outbox** : réelle (destinataire parmi propriétaire, contacts, référents), test (adresse de test vérifiée et **absente** des destinataires réels) et simulation (adresse utilisée ∈ allowlist, allowlist ∩ réels = ∅, relu à **chaque** envoi ; préfixe `[SIMULATION]`, un seul destinataire d'enveloppe, aucun Cc/Cci). Toute violation tue la ligne (`DEAD`, `isolation:<code>`), sans repli. Des `CHECK` SQL défendent aussi l'isolation. Les journaux ne contiennent que des adresses masquées.
- **Transport** : SMTP explicite par `RELAIS_SMTP_URL` (Mailpit en test) ; `courierFrom` refuse tout message dont une adresse est rejetée. Pas de repli vers un autre serveur.
- **Modèles** : sept modèles par défaut dans le code, surcharges en base validées (variables autorisées par modèle, pas de `<script>`, `javascript:`, iframe, objet), valeurs HTML échappées, objet sans saut de ligne. Modification et rétablissement : réauthentification.
- **Délivrabilité** : tests périodiques configurables, adresses de test vérifiées par code à 6 chiffres (15 min, 5 essais), constat manuel (reçu / indésirable / non reçu), diagnostic SPF/DMARC par DNS (DKIM non vérifiable par DNS seul, annoncé tel quel).
- **Worker** : `worker.ts` évalue le plan et remet les messages toutes les `RELAIS_SCHEDULER_INTERVAL_SECONDS` (300 par défaut, 5 à 3600).
- **Interface** : pages Continuité, Notifications, Simulations ; confirmation publique `/confirmation` et `/simulation/confirmation`.

## Règles à valider par le propriétaire
1. **Référents** : l'avis d'activation et la révocation à la reprise passent par un port qui ne renvoie aucune adresse avant le lot 5 ; aujourd'hui l'activation ne notifie personne d'autre que l'historique.
2. **SMTP** : configuré par variable d'environnement ; l'administration en base (hôte, identifiants chiffrés, Reply-To) prévue par `docs/05` est reportée.
3. **Premier message** : la demande de confirmation part au propriétaire seul.
4. **Armement** : exige un transport e-mail actif et remet le cycle à zéro ; un changement de réglages ne recalcule l'échéance qu'en veille.
5. **Modèles** : alertes famille/technique, opérations et tâches, alertes techniques arrivent avec les lots concernés ; variable supplémentaire `verification.code` pour la vérification d'adresse de test.
6. **Reprise de contrôle** : blocage des opérations, téléchargements et liens reporté aux lots 5 à 7 ; indépendance du verrouillage d'urgence non câblée dans le scheduler.

## Migration
`20261207090000_continuite_notifications_simulation` : **sauvegarde préalable obligatoire** ; retour arrière = restauration de la sauvegarde (les nouvelles tables sont autonomes, aucune donnée existante n'est modifiée).

## Tests
Unitaires du moteur et des modèles ; intégration sur PostgreSQL de test (refus d'accès sur 28 routes, cycle nominal J30/37/44/51, idempotence, échec SMTP, interruption longue, concurrence confirmation/activation, reprise, maintenance, scheduler bloqué, isolation et falsification d'outbox, contraintes SQL) ; couverture 100 % lignes et branches sur `cycle`, `recipients`, `continuity.service`, `simulation.service`, `delivery.service` ; composants Angular ; E2E Playwright (`tests/e2e/continuity.journey.spec.ts`) avec Mailpit uniquement.
