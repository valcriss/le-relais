# Le Relais — Cahier des charges de référence

Version de cadrage 1.0 — 5 décembre 2026. Projet personnel, non commercial. Ce document et les spécifications `docs/` constituent la référence pour le développement. Les décisions ultérieures de l'utilisateur prévalent sur les propositions antérieures.

## Mission
Permettre aux personnes de confiance de gérer les affaires du propriétaire lors d'une absence prolongée, principalement son infrastructure OVH, ses sites professionnels et personnels, mais également ses documents, souvenirs et comptes. Le système constate une absence de réponse, jamais un décès. Il ouvre automatiquement les droits préparés, sans effectuer automatiquement de fermeture de service.

## Décisions structurantes
- Propriétaire unique ; aucun SaaS commercial, inscription publique, facturation ou multi-tenant.
- Aucun scénario d'absence temporaire. Plan unique, activation automatique après trois demandes sans réponse (N puis X, X, X jours).
- Admin : email, mot de passe, TOTP et première Passkey obligatoires à l'installation ; connexion classique + TOTP ou Passkey avec vérification utilisateur.
- Référents : plusieurs emails par personne ; liens personnels permanents révocables, accès uniquement lorsque le plan est actif ; vérification email supplémentaire pour opérations sensibles.
- Dossiers racines avec droits simples par personne, héritage intégral, aucune exception ni permission sur un descendant. Un template intégré au code, immuable après création. Dix templates.
- Bitwarden demeure le coffre des accès humains ; aucun gestionnaire de mots de passe dans Le Relais. Secrets techniques d'export côté agent.
- Agent Go multi-serveurs, Docker et binaire Linux, connexion sortante mTLS, ressources déclarées manuellement, scripts locaux autorisés, aucune commande libre ni SSH.
- Recettes visuelles, exports, archives, démarrage/arrêt/redémarrage autorisés sur ressources déclarées ; aucune suppression de ressources ni action disruptive automatique.
- Simulation isolée : jamais de mail aux destinataires réels, jamais d'action sur agent réel ou de modification du plan réel.
- Angular, Angular Material, Fastify, Prisma, PostgreSQL, Go, pnpm, Docker Compose, GitHub Actions/GHCR ; Storybook, Vitest, Go Test, Playwright, Mailpit.
- Design documentaire inspiré de Confluence, symbole de transmission, Lucide, Inter, JetBrains Mono, thèmes clair/sombre.
- Sauvegardes complètes chiffrées, restauration sécurisée, export documentaire autonome, supervision externe.

## Documentation
- [Vision et périmètre](docs/01-vision.md)
- [Authentification administrateur et sessions](docs/02-authentication.md)
- [Plan unique de continuité](docs/03-continuity-plan.md)
- [Personnes de confiance](docs/04-trusted-users.md)
- [Notifications et délivrabilité](docs/05-notifications.md)
- [Isolation des simulations](docs/06-simulation.md)
- [Dossiers et templates](docs/07-folders-and-templates.md)
- [Permissions par dossier racine](docs/08-permissions.md)
- [Fichiers, documents et galerie](docs/09-file-storage.md)
- [Agent technique Go](docs/10-agent.md)
- [Recettes et moteur d’exécution](docs/11-recipes.md)
- [Archives et destinations](docs/12-archives.md)
- [Démarches et collaboration](docs/13-task-management.md)
- [Espace des personnes de confiance](docs/14-trusted-user-interface.md)
- [Sauvegarde et restauration du Relais](docs/15-backup-restore.md)
- [Supervision et maintenance](docs/16-monitoring.md)
- [Sécurité transversale et menaces](docs/17-security.md)
- [Architecture et conventions techniques](docs/18-architecture.md)
- [Modèle de données conceptuel](docs/19-data-model.md)
- [Contrats API — cadrage](docs/20-api.md)
- [Stratégie de tests obligatoire](docs/21-testing-strategy.md)
- [Industrialisation et CI/CD](docs/22-ci-cd.md)
- [Identité visuelle et design system](docs/23-design-system.md)
- [Roadmap et critères de passage](docs/24-roadmap.md)

Voir également [AGENTS.md](AGENTS.md), [README.md](README.md) et les ADR dans `docs/adr/`.
