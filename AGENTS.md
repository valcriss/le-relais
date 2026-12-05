# Instructions impératives aux agents de développement

Lire `project.md`, les documents du domaine concerné et les ADR avant toute modification. Les spécifications validées sont normatives ; les détails proposés ou ouverts ne sont pas des décisions acquises. En cas de contradiction, appliquer les décisions les plus récentes et signaler toute ambiguïté structurante. Ne pas modifier une règle métier sans validation du propriétaire.

## Développement
- Respecter le monorepo, la séparation domain/application/infrastructure/presentation, les composants Angular standalone et le design system. Privilégier la simplicité, éviter les abstractions et dépendances inutiles. Justifier toute dépendance structurante et documenter les ADR.
- Aucun accès SSH, terminal distant, commande arbitraire, découverte automatique des ressources ou suppression Docker. Aucun mot de passe utilisateur de services dans la console. Ne jamais exposer le socket Docker brut à la console.
- Contrôler les droits côté serveur pour chaque ressource, recherche, export, téléchargement, événement SSE et tâche. Refus par défaut. Les dossiers descendants héritent exclusivement de leur racine.
- Les simulations et tests ne doivent jamais joindre un destinataire réel ou un agent de production. Utiliser uniquement des fixtures synthétiques, des transports dédiés, Mailpit et des ressources isolées. Interdire tout fallback réel.
- Ne pas journaliser secrets, tokens, cookies, OTP, URLs d'accès personnelles ou dumps. Valider entrées, appliquer CSRF/XSS/SSRF, limites, TLS et protections de rejeu. Ne pas contourner les contrôles de sécurité.
- Ne jamais introduire un style ad hoc : utiliser les tokens et composants communs. Interface en français, accessible au clavier, responsive, thèmes clair/sombre. Pas de dégradés décoratifs, glassmorphism, emojis fonctionnels ou cartes superflues.

## Qualité et Definition of Done
Chaque fonctionnalité comprend ses tests unitaires, tests d'intégration API et refus d'accès, E2E Playwright pour les parcours significatifs, gestion d'erreur, audit si sensible et documentation. Chaque correction comprend un test de non-régression. Couverture globale minimale : lignes 85 %, branches 80 % ; modules critiques : lignes et branches 100 % (authentification/tokens, ACL, continuité/échéances, isolation simulation, sécurité agent). Mesurer séparément les composants, ne pas masquer un module faible par une moyenne. Les seuils ne remplacent pas les assertions métier. Interdiction de supprimer, ignorer ou affaiblir des tests pour rendre la CI verte.

Exécuter les contrôles pertinents (`make check`, suites ciblées, lint, compilation, tests) et indiquer précisément ceux non exécutés. Aucun déploiement ni publication d'image de production si un contrôle obligatoire échoue. Ne jamais prétendre qu'un test a réussi sans l'avoir exécuté. Conserver traces et rapports sans données sensibles.

## Livraison
Conventional Commits, SemVer, CHANGELOG, ADR pour décisions importantes. Images versionnées, déploiement manuel, sauvegarde avant migration et retour arrière documenté. Mettre à jour la documentation en même temps que le code. Une fonctionnalité non testée n'est pas terminée.
