# Plan unique de continuité

## Cycle nominal
N et X configurables en jours ; valeurs proposées N=30, X=7, envoi 09h00 Europe/Paris. Dernière confirmation à J0. J+N : premier email ; J+N+X : première relance ; J+N+2X : dernière relance ; J+N+3X : activation automatique et notification de toutes les adresses des référents. Aucun accord supplémentaire des contacts. Exemple : J30/J37/J44/J51. Aucun plan temporaire.

| État | Événement suivant |
|---|---|
| STANDBY | Échéance N, premier email |
| AWAITING_CONFIRMATION | Échéance X, relance 1 |
| REMINDER_1 | Échéance X, relance 2 |
| REMINDER_2 | Échéance X, activation |
| CONTINUITY_ACTIVE | Reprise de contrôle admin |

Confirmation explicite via page ouverte par token aléatoire, limité, à usage unique ; GET ne change rien, POST confirme. Confirmation avant activation invalide anciens tokens et relances et réinitialise le cycle. Confirmation manuelle depuis admin possible. Une confirmation tardive après activation ne suffit pas à révoquer les droits : reprendre le contrôle avec authentification renforcée.

## Persistance et incidents
Horloge injectable, échéances UTC, affichage local. Scheduler périodique (5 min proposé), transaction et verrou pour transitions concurrentes, outbox persistante et clés d'idempotence. Échec SMTP ne compte pas comme demande réussie ; incident signalé, retry et délai complet après envoi effectif. Un succès SMTP n'est pas une preuve de réception. Après interruption longue, ne jamais expédier toutes les relances d'un coup ; conserver les délais utiles. Activation et ouverture des droits atomiques ; notification des référents avec retry individuel. Éviter les doubles notifications autant que possible ; SMTP ne garantit pas exactement une livraison.

## Reprise et maintenance
Admin réauthentifié désactive, révoque sessions, liens de partage et nouveaux téléchargements, bloque opérations nouvelles, annule sûrement les opérations en cours si possible, notifie les contacts, conserve historique et crée un nouveau cycle. Les copies déjà téléchargées ne sont pas révocables. Chaque activation possède un identifiant et ses instances de tâches. Verrouillage d'urgence indépendant. Maintenance suspend échéances et décale les dates ; restauration bloque scheduler jusqu'à validation habilitée.

## Acceptation
Tester chaque frontière temporelle, confirmation simultanée à l'activation, redémarrage, erreur SMTP, changement d'heure, maintenance, relances non doublées, activation automatique et révocation. Aucune action Docker n'est déclenchée par l'activation elle-même.

> Implémentation (lot 4) : voir [ADR 0017](adr/0017-continuite-notifications-simulation.md) et les routes de `docs/20-api.md`.
