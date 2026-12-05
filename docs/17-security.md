# Sécurité transversale et menaces

## Actifs et frontières
Données personnelles et clients, liens permanents, clés, agent privilégié, archives, scheduler, destinataires. Menaces : accès illégitime via lien volé, console compromise, restauration ancienne, traversal, fuite logs, SMTP en panne, simulation mal routée, recette disruptive, sauvegarde illisible. Le plan actif ne prouve ni décès ni autorité juridique ; les référents suivent les instructions et obligations applicables. Pas de fermeture automatique.

## Contrôles
Argon2id mot de passe ; tokens référents et secours hashés ; TOTP/SMTP/stockages chiffrés ; documents internes et sauvegardes chiffrés ; archives selon recette ; secrets services côté agent ; clés privées locales ; TLS/mTLS. Clé principale hors DB, rotation et récupération indépendante, anciennes archives lisibles. Algorithmes/format exacts à spécifier avec bibliothèques éprouvées, aucune crypto maison. Validation backend, ACL, CSRF, XSS, SQLi, SSRF, traversal, rate limit, cookies Secure HttpOnly, CSP/en-têtes, rejeu, tailles, upload sécurisé, secrets redacted, pas de télémétrie tierce sur liens. Vérifier logs Docker et métadonnées avant exposition. Préserver séparation simulation et réel.

## Centre de sécurité
Gestion mot de passe, TOTP, Passkeys, codes secours, sessions, liens, certificats agents, audit, verrouillage urgence. Réauthentification récente pour actions sensibles. Verrouillage : sessions et liens référents bloqués, nouveaux téléchargements/recettes bloqués, liens partage révoqués, annulation sûre si possible, admin conservé, état plan inchangé, levée réauthentifiée. Les archives déjà récupérées ne sont pas révocables.

## Audit
Append-only applicatif, distinct des logs techniques, acteur/date/type/ressource/résultat/correlation ID, conservation illimitée proposée et archivage externe. Connexions succès/échec, ACL, emails modifiés, liens générés/révoqués, plan, consultation dossier, téléchargement, recette, opérations Docker, partage, tâches, restauration, sécurité. Aucun secret. Accès admin et vues référents filtrées. Ne pas prétendre immutabilité contre administrateur système ; protection anti-altération externe à concevoir si nécessaire.

## Contrôles de livraison
Trivy, dépendances, Gitleaks, SAST, SBOM, Docker, licences, OWASP ZAP. Bloquer critiques applicables, exception explicite temporaire documentée. Tests de contournement, concurrence, révocation pendant flux, action hors liste blanche et isolation. Qualification sécurité avant usage réel ; lien permanent est un secret puissant même avec OTP ciblé.
