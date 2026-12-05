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

## Implémentation : sécurité des agents (lot 6, ADR 0019 proposé)
Écoute dédiée TLS 1.3 avec certificat client obligatoire (hors enrôlement) ; identité = empreinte du certificat de **la connexion**, jamais un en-tête ; autorité interne épinglée par l'agent ; jeton d'enrôlement 256 bits à usage unique, haché, 401 uniforme, limité en débit ; renouvellement et révocation immédiats ; aucune capacité d'exécution (pas de commande, SSH, terminal, socket Docker, découverte). Politique locale immuable, chemins relatifs confinés (`os.OpenRoot`), liens symboliques et non-réguliers refusés, plages et expirations validées, rejeu refusé, résultats bornés. Réponses de fichiers : `nosniff`, CSP stricte (sandbox en pièce jointe), aucun cookie transmis à l'agent. Aucun secret, jeton ni clé dans les journaux (agent et console). Agents et destinataires de production jamais joints par les tests : transports dédiés, boucle locale, fichiers synthétiques.
