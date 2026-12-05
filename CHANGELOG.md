# Changelog

Format [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versionnage [SemVer](https://semver.org/lang/fr/).

## [Non publié]

### Ajouté
- Lot 3 : dossiers (arbre, dix modèles immuables, déplacement avec aperçu et confirmation des pertes de droits), droits portés par les racines uniquement (héritage exclusif, filtrage SQL, 404 anti-divulgation), personnes de confiance minimales, contacts globaux, procédures Markdown, documents internes chiffrés (AES-256-GCM par blocs, Range, aperçu des types sûrs), interface Angular (arborescence, fiche, droits, contacts, documents), E2E Playwright, ADR 0016 (proposé). Migration `20261206090000_dossiers_acl` (sauvegarde préalable obligatoire) ; nouveau volume `relais-files`.
- Lot 2 (tranche 2) : Passkeys WebAuthn (user verification obligatoire, plusieurs par propriétaire), dix codes de récupération hashés et finalisation transactionnelle du setup (assistant clos définitivement), interface Angular (installation, connexion, centre de sécurité, réauthentification), E2E Playwright avec authentificateur virtuel, notification et historique de connexion (SMTP explicite, Mailpit en test), verrouillage d'urgence, régénération des codes de secours, ADR 0015 (proposé), procédure de récupération hors ligne (proposition, `docs/25-recovery-procedure.md`).
- Lot 2 (tranche 1) : Prisma/PostgreSQL, setup protégé (jusqu'au TOTP), connexion mot de passe + TOTP/code de secours, sessions, CSRF, step-up, verrouillage, limitation de débit, audit en ajout seul, tests d'intégration sur base réelle, ADR 0014 (proposé).
- Lot 1 : tokens et thèmes clair/sombre, design system (icônes Lucide, badges, encadrés, fil d'Ariane, gabarit responsive), Storybook, prototype fictif de 10 écrans, tests Playwright (axe WCAG 2.2 AA, visuel, clavier, mobile), ADR 0013.
- Lot 0 : monorepo pnpm (frontend Angular, backend Fastify, agent Go, `@relais/contracts`), Makefile, Dockerfiles, Compose (base, dev, test), CI GitHub Actions, workflow de release manuel, ADR 0011 et 0012.

### Modifié
- Page d'arrivée après connexion : `/dossiers`. Variables `RELAIS_STORAGE_DIR`, `RELAIS_MAX_UPLOAD_MB`, `RELAIS_API_RATE_LIMIT`. Le proxy nginx accepte des dépôts jusqu'à 100 Mo sans mise en tampon.
- Le jeton CSRF est dérivé du jeton de session et restitué par `GET /auth/session` ; `GET /auth/session` retourne désormais `csrfToken`.
- Variables de configuration : `RELAIS_WEBAUTHN_RP_ID`, `RELAIS_WEBAUTHN_RP_NAME`, `RELAIS_SMTP_URL(_FILE)`, `RELAIS_MAIL_FROM`, `RELAIS_AUTH_RATE_LIMIT`. Le proxy nginx du frontend relaie `/api/` vers le backend. Migration `20261205180000_passkeys_historique` (sauvegarde préalable obligatoire).
