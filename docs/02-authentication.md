# Authentification administrateur et sessions

## Initialisation
Aucun compte ni mot de passe par défaut. Assistant protégé par SETUP_TOKEN fourni par secret de déploiement. Créer un propriétaire unique (nom, prénom, email, mot de passe et confirmation), mot de passe minimum proposé 12 caractères, Argon2id. Enrôler TOTP avec QR et validation d'un code, enregistrer au moins une Passkey WebAuthn, générer dix codes de récupération à usage unique (hashés, affichés une seule fois). L'installation ne devient opérationnelle qu'après validation de toutes les étapes ; transaction et verrou garantissent l'unicité. Désactiver définitivement l'assistant après succès, même après redémarrage.

## Connexion et sécurité
Email + mot de passe + TOTP ou Passkey avec user verification requise. Plusieurs Passkeys possibles. Codes de secours après mot de passe ; révocables/régénérables. TOTP non désactivable. Cookies Secure, HttpOnly, SameSite adapté, rotation session, protection CSRF et rate limiting. Réauthentification récente pour modification du plan, ACL, secrets, liens, sécurité et verrouillage. Historique des connexions, notifications de nouvelle connexion, révocation individuelle et globale. Paramètres exacts de sessions admin à fixer avant implémentation.

## Récupération
Procédure hors ligne indépendante de Bitwarden et du serveur, documentée, à tester. Aucun reset email seul ne doit contourner MFA. Les règles de récupération et le RP ID WebAuthn doivent être fixés avant production. En restauration avec changement de domaine, prévoir réenrôlement sécurisé des Passkeys.

## Acceptation
Concurrent setup : un seul propriétaire. QR/code invalide, Passkey absente, token invalide : échec. Après configuration, route setup inutilisable. Tester codes consommés, rejeu, fixation de session, refus de réauthentification, révocation et récupération.
