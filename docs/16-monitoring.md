# Supervision et maintenance

## Santé
Dashboard API, DB, scheduler dernier passage, SMTP dernier succès, délivrabilité dernier test, agents, stockage, destinations, sauvegarde, dernier test restauration, certificats et plan. Diagnostics manuels et périodiques. Endpoints /health/live et /health/ready minimaux, /health/status et /metrics Prometheus restreints ; heartbeat scheduler vers supervision indépendante. Aucun détail sensible public. Uptime Kuma ou autre outil indépendant au choix, pas de dépendance fournisseur obligatoire.

## Alertes
Critique : scheduler, SMTP répété, sauvegarde impossible ; haute : agent, disque, destination, recette, certificat ; normale : informations obsolètes, restauration ancienne ; information : version. Seuils/fréquences configurables, centre de notifications, email, webhook, ntfy, Gotify. Avant activation admin seul ; après activation référents concernés selon droits et configuration. Continuité déclenchée exclusivement par cycle email, jamais par panne technique. Tests canaux exclusivement destinations test. Les endpoints webhook sont soumis à SSRF, destinations autorisées.

## Fraîcheur et préparation
Dates de vérification contacts, procédures, dossiers, recettes, accès Bitwarden, délivrabilité, sauvegardes. Rappels configurables admin. Indicateur consultatif fondé sur critères objectifs (contacts vérifiés, ACL, simulation, copie externe, procédures, recettes testées, Bitwarden). Ne garantit pas disponibilité.

## Maintenance
Version console/agents, compatibilité, changelog, détection facultative version, sauvegarde avant migration, retour arrière documenté, images versionnées, déploiement manuel. Mode maintenance admin/CLI : référents et nouvelles recettes suspendus, opérations en cours finalisées sûrement, scheduler/notifications suspendus, échéances décalées, supervision/journaux/sauvegarde/restauration accessibles. Alerte externe en cas d'oubli. Ne pas confondre maintenance et verrouillage d'urgence. Tester reprise après crash et maintenance prolongée.

## Implémentation : santé des agents (lot 6)
Chaque agent publie toutes les 30 s version, version de protocole, ressources déclarées (disponibilité, espace libre) et indicateurs de santé ; la console affiche **En attente d'enrôlement / En ligne / Hors ligne (90 s sans battement) / Révoqué**, signale une version incompatible et date l'expiration du certificat. Le conteneur de l'agent expose un `HEALTHCHECK` fondé sur un témoin local écrit à chaque battement accepté. Alertes sur agents hors ligne, inventaire Docker et supervision globale : lots 7 et 8.

## Implémentation (lot 8, ADR 0021 proposé)
Livré : `/health/live` et `/health/ready` (publics, minimaux), `GET /api/v1/system/status` (session complète : base, mode, scheduler, SMTP, délivrabilité, plan, agents, certificats, stockage, sauvegardes, copie indépendante), `/metrics` Prometheus (jeton `RELAIS_METRICS_TOKEN`, 404 sinon), mode maintenance (page Système et `relais maintenance on|off`) et mode sécurisé. **Non livré** : alertes externes (e-mail, webhook, ntfy, Gotify), centre de notifications, indicateur de préparation, fraîcheur des données, supervision du scheduler par un service indépendant (le dernier passage est exposé, pas poussé).
