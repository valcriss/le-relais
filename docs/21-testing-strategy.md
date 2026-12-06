# Stratégie de tests obligatoire

## Seuils
Unitaires Vitest et Go Test ; intégration API/DB/agent ; E2E Playwright ; restauration ; sécurité et visuel. Lignes globales >=85%, branches >=80% ; modules critiques lignes/branches 100% : auth/tokens, ACL, continuité/échéances, isolation simulation, sécurité agent. Go Test natif rapporte couverture de statements, pas branches : définir outil ou stratégie mesurable avant CI sans prétendre que statements = branches. Tests des comportements obligatoires indépendamment des métriques. Bug = test non-régression. Aucun affaiblissement de seuil/test sans validation.

## Matrice E2E minimale
| Parcours | Assertions |
|---|---|
| Setup | singleton, MFA, Passkey virtuelle, récupération, verrouillage setup |
| Auth | erreurs, session, OTP, révocation, accès direct API |
| Dossiers | 10 templates, immuabilité, ACL racine, déplacement, recherche |
| Fichiers | aperçu, galerie, Range, gros fichier, agent absent, traversal |
| Continuité | J30/37/44/51, confirmation explicite, activation, reprise |
| Emails | Mailpit, HTML/texte, destinataires multiples, erreur SMTP |
| Simulation | aucun mail réel, aucun agent réel, état réel inchangé |
| Référents | lien permanent, OTP ciblé, droits, sessions, aucun upload |
| Recettes | vrai dump fixture, volumes, finalisation, annulation, crash |
| Archives | hash, chiffrement, copie, partage TTL, rétention, restauration |
| Tâches | dépendances, commentaires, attribution, clôture, nouvelle activation |
| Sauvegarde | restauration vierge, clé fausse, corruption, ancien plan bloqué |
| Sécurité | accès ID, SSRF, XSS, CSRF, rejeu, liens, logs, concurrence |
| Interface | clavier, mobile, thèmes, non-régression visuelle |

## Environnement
Compose isolé, PostgreSQL, Mailpit, agent fixture et vrai Docker isolé pour exports, MySQL/Postgres/SQLite et volumes fictifs. Horloge injectable côté backend et simulation, jamais endpoint de manipulation du temps en prod. Fixtures synthétiques, aucune donnée ou adresse réelle ; bloquer egress prod. Chromium principal, Firefox/WebKit complémentaires, mobile. Traces/screenshots/rapports sur échec, filtrés secrets. Tests unitaires déterministes, aucun sleep de plusieurs jours, tester DST et concurrence. Simuler crash et reprise, SMTP, disk full, backup ancien, agent indisponible. Tests de restauration automatisés en CI et tests réels périodiques distincts.

## Implémentation de la qualification (lot 9, ADR 0022 proposé)
Voir [26-qualification](26-qualification.md) : tests de refus par défaut sur la table des routes, absence de secrets dans les journaux, restauration sur seconde base, SBOM ; écarts restants listés.
