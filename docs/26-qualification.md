# Qualification avant usage réel (lot 9)

**État : la console n'est PAS qualifiée pour un usage réel.** Ce document sépare ce qui est vérifié automatiquement (et rejoué à chaque CI) de ce qui reste à faire, y compris les vérifications réelles par l'administrateur. Il ne remplace pas la section « Go/no-go avant production » de la [roadmap](24-roadmap.md).

## Vérifié automatiquement (tranche livrée, ADR 0022 proposé)
| Contrôle | Où |
|---|---|
| **Refus par défaut** : toute route sans garde doit figurer dans une liste publique justifiée (`src/security.int.test.ts`) ; une nouvelle route non gardée fait échouer la CI | intégration |
| Sans session, **aucune** des routes (≈ 180) ne répond par un succès ni une erreur serveur, sauf la liste publique | intégration |
| Une session **partielle** (mot de passe sans second facteur) n'ouvre aucune route d'administration | intégration |
| **Aucun secret dans les journaux**, niveau trace : mot de passe, code TOTP, secret TOTP, cookie, jeton CSRF, clé de sauvegarde, codes de secours | intégration |
| **Restauration dans une seconde base PostgreSQL vierge**, dossiers de fichiers neufs, trousseau reconstruit : comptes identiques table par table, envois annulés, sessions absentes, mode sécurisé, source intacte (`restore.int.test.ts`) | intégration |
| Mauvaise clé principale, mauvaise clé de sauvegarde, fichier corrompu, base non vide, schéma différent | intégration (lot 8) |
| **SBOM CycloneDX** et rapport de licences publiés comme artefacts de la CI (licences : non bloquant) | CI |
| **SAST CodeQL** (JavaScript/TypeScript et Go, requêtes `security-extended`, workflow `codeql.yml`), **govulncheck** (agent Go) et **scan Trivy des trois images** construites (CRITICAL/HIGH corrigeables, bloquant) | CI (lot 9, tranche 2 : non exécutés localement, première exécution en CI) |
| Secrets (Gitleaks), dépendances (`pnpm audit`), système de fichiers (Trivy), Go (`vet`, `-race`, seuils par paquet), images construites | CI (existants) |

## Écarts connus par rapport à la matrice de [21-testing-strategy](21-testing-strategy.md)
- **Navigateurs** : Chromium seul (desktop, mobile Pixel 7) ; Firefox et WebKit non exécutés.
- **Restauration** : pas de Compose éphémère complet (images construites, base et volumes neufs, Playwright sur la console restaurée). La restauration est testée sur une seconde base du même serveur de test.
- **Sécurité dynamique** : OWASP ZAP absent de la CI ; aucune politique de licences décidée. Les résultats CodeQL sont à consulter dans l'onglet Sécurité du dépôt (le job échoue seulement si l'analyse elle-même échoue ; la règle de blocage sur alertes est à décider par le propriétaire).
- **Test instable** : « installations concurrentes » (E2E auth) a échoué une fois en CI puis réussi au rejeu ; 12 exécutions locales isolées réussissent, cause non établie, test inchangé.
- **SSRF** : aucune fonctionnalité sortante pilotée par l'utilisateur n'existe encore (pas de webhook ni de destination distante) ; le test devra accompagner leur ajout.
- **Rejeu et concurrence** : couverts par domaine (TOTP, OTP référent, jeton d'enrôlement, installation concurrente) mais pas par un test transversal.
- **Docker, bases de données et volumes réels** (recettes, exports) : lot 7 limité aux fichiers et commandes préautorisées ; non qualifiés.
- **Résilience** : crash console pendant une sauvegarde, disque plein, SMTP en panne prolongée, maintenance prolongée : couverts partiellement (reprise des jobs, backoff) ; pas de scénario de bout en bout.
- **Test périodique de restauration** et suivi de sa date : non implémentés.

## Vérifications réelles à faire par l'administrateur avant armement
1. Sauvegarde réelle, copie **hors serveur**, puis restauration sur une machine vierge avec la clé principale et la clé de sauvegarde conservées séparément ; connexion, validation de la reprise, relecture de l'audit.
2. SMTP réel : réception (hors spam) du test de délivrabilité vers une adresse de test que vous contrôlez ; SPF/DKIM/DMARC.
3. Activation et révocation **isolées** (adresses de test), puis panne SMTP, console et agent.
4. Récupération hors ligne de l'accès : procédure [25](25-recovery-procedure.md), **non implémentée** (autorité habilitée à décider).
5. Agents réels : politique locale minimale, certificats, révocation.
6. Ne pas armer le plan tant que 1 à 5 ne sont pas faits ; aucune donnée de production dans le dépôt.
