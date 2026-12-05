# Notifications et délivrabilité

## Administration
SMTP hôte, port, TLS/STARTTLS, identifiants chiffrés, expéditeur, Reply-To, adresses de test vérifiées. Modèles en base : objet, HTML et texte, aperçu, variables autorisées et échappées (owner.firstName, contact.firstName, portal.url, lastConfirmation.date, absence.days, confirmation.url). Modèles pour demande, deux relances, alertes familial/technique, reprise de contrôle, opérations/tâches, alertes techniques. Aucun modèle d'absence temporaire. Pas d'envoi automatique aux clients professionnels ; modèles de courrier à copier manuellement possibles.

## Envois
File persistante, retry avec backoff, statut par adresse, historique horodaté, erreur explicite. Distinguer SMTP accepté, rejet, réception confirmée, spam et non reçu. Ne pas prétendre connaître la boîte de réception sans confirmation utilisateur. Aucun secret dans logs. Lien d'accès généré uniquement pour contexte réel autorisé ; redirection test avant transport.

## Tests réels
Envoyer un modèle ou tous vers des adresses de test vérifiées et distinctes de tous les destinataires réels (y compris propriétaire). Même SMTP, expéditeur et rendu, données fictives et liens isolés. Pas de préfixe pour test de délivrabilité représentatif ; simulation complète avec [SIMULATION]. Historique séparé et résultat manuel boîte principale/spam/non reçu. Tests périodiques configurables (30j proposé), rappel spam (90j proposé). Diagnostic SMTP/TLS/SPF/DKIM/DMARC ; vérifier signature/alignement sur message reçu si nécessaire, DNS seul insuffisant. Aucun diagnostic ne garantit la délivrabilité.

## Acceptation
Vérifier destinataires d'enveloppe, To/CC/BCC, rendu HTML/texte, variables invalides, échecs partiels, retry, historique, test sans changement de plan. Mailpit pour CI, aucun SMTP réel dans CI.

> Implémentation (lot 4) : voir [ADR 0017](adr/0017-continuite-notifications-simulation.md) et les routes de `docs/20-api.md`.
