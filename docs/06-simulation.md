# Isolation des simulations

## Invariants impératifs
SIM-001 contexte isolé et persistant par simulation ; SIM-002 toutes adresses d'enveloppe et To/CC/BCC remplacées par une allowlist test ; SIM-003 aucun destinataire réel, propriétaire inclus ; SIM-004 bloquer sans adresse test valide ; SIM-005 aucun effet métier réel ; SIM-006 historique indépendant ; SIM-007 contexte conservé au redémarrage ; SIM-008 tests obligatoires ; SIM-009 aucun appel opérationnel à un agent réel ; SIM-010 tokens de simulation inutilisables en réel.

## Architecture
Transport de simulation dédié, contrôle final avant SMTP, vérification à chaque envoi contre liste réelle normalisée ; aucune possibilité de fallback. Séparer tables ou namespace de tâches, horloges, tokens, sessions et événements. Une simulation ne suspend ni ne réinitialise le scheduler réel. Les variables de modèles ne doivent pas réintroduire un vrai lien. Aucune URL de partage réelle, aucun webhook/ntfy/gotify réel, aucune exécution réelle sur infrastructure. L'environnement CI bloque le réseau de production et utilise Mailpit.

## Modes
Prévisualisation référent : lecture seule. Simulation interactive : données et tâches fictives, opérations simulées. Simulation complète : accélérer N/X, simuler les trois emails et activation, visualiser l'état. Test réel de recette admin est un mode distinct, explicite, sans notification aux référents ; ce n'est jamais une simulation.

## Acceptation
Tester absence/chevauchement d'email de test, CC/BCC, erreur SMTP, redémarrage, concurrence réel/simulé, token croisé, agent réel inaccessible à simulation, permissions et échéances réelles inchangées. Les logs distinguent destinataire prévu et effectivement utilisé sans divulguer de secrets.

> Implémentation (lot 4) : voir [ADR 0017](adr/0017-continuite-notifications-simulation.md) et les routes de `docs/20-api.md`.
