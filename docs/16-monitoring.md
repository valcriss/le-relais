# Supervision et maintenance

## Santé
Dashboard API, DB, scheduler dernier passage, SMTP dernier succès, délivrabilité dernier test, agents, stockage, destinations, sauvegarde, dernier test restauration, certificats et plan. Diagnostics manuels et périodiques. Endpoints /health/live et /health/ready minimaux, /health/status et /metrics Prometheus restreints ; heartbeat scheduler vers supervision indépendante. Aucun détail sensible public. Uptime Kuma ou autre outil indépendant au choix, pas de dépendance fournisseur obligatoire.

## Alertes
Critique : scheduler, SMTP répété, sauvegarde impossible ; haute : agent, disque, destination, recette, certificat ; normale : informations obsolètes, restauration ancienne ; information : version. Seuils/fréquences configurables, centre de notifications, email, webhook, ntfy, Gotify. Avant activation admin seul ; après activation référents concernés selon droits et configuration. Continuité déclenchée exclusivement par cycle email, jamais par panne technique. Tests canaux exclusivement destinations test. Les endpoints webhook sont soumis à SSRF, destinations autorisées.

## Fraîcheur et préparation
Dates de vérification contacts, procédures, dossiers, recettes, accès Bitwarden, délivrabilité, sauvegardes. Rappels configurables admin. Indicateur consultatif fondé sur critères objectifs (contacts vérifiés, ACL, simulation, copie externe, procédures, recettes testées, Bitwarden). Ne garantit pas disponibilité.

## Maintenance
Version console/agents, compatibilité, changelog, détection facultative version, sauvegarde avant migration, retour arrière documenté, images versionnées, déploiement manuel. Mode maintenance admin/CLI : référents et nouvelles recettes suspendus, opérations en cours finalisées sûrement, scheduler/notifications suspendus, échéances décalées, supervision/journaux/sauvegarde/restauration accessibles. Alerte externe en cas d'oubli. Ne pas confondre maintenance et verrouillage d'urgence. Tester reprise après crash et maintenance prolongée.
