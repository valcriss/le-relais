# Récupération hors ligne de l'accès administrateur — PROPOSITION

> **Statut : proposition à valider par le propriétaire.** `docs/02-authentication.md` exige une procédure hors ligne, indépendante de Bitwarden et du serveur, documentée et testée. Rien ci-dessous n'est une règle acquise ; l'autorité habilitée et les étapes finales sont des décisions ouvertes (`docs/24-roadmap.md`). Aucune commande de récupération n'est encore implémentée : elle relève du lot 8 (CLI de maintenance).

## Principes (issus de la spécification)
- Aucune réinitialisation par e-mail seule : l'e-mail ne contourne jamais l'authentification multifacteur.
- La récupération ne dépend ni de Bitwarden ni du fonctionnement de la console.
- Le Relais ne déverrouille rien lui-même à distance : l'accès exige une présence physique ou un accès d'exploitation au serveur, hors de la console (la console n'offre ni SSH ni commande libre).

## Niveaux de perte et réponse proposée
| Situation | Réponse |
|---|---|
| Appareil TOTP perdu, codes de secours disponibles | Connexion avec un code de secours (usage unique), puis réenrôlement dans le centre de sécurité et régénération des codes. |
| Passkey perdue, TOTP disponible | Connexion mot de passe + TOTP, ajout d'une nouvelle Passkey, suppression de l'ancienne (réauthentification récente exigée). |
| Plus aucun facteur utilisable (TOTP, Passkeys, codes) | Procédure hors ligne ci-dessous. |
| Changement de domaine ou de RP ID (restauration ailleurs) | Les Passkeys deviennent inutilisables : procédure hors ligne, puis réenrôlement. |

## Procédure hors ligne proposée (**non implémentée au lot 8** : l'autorité habilitée reste à décider ; à tester)
1. **Matériel conservé hors ligne** (enveloppe scellée, coffre physique, personne de confiance désignée par le propriétaire — à décider) : dix codes de secours imprimés lors de l'installation, copie de la clé principale (`master_key`) et du jeton d'installation, procédure imprimée.
2. L'opérateur (le propriétaire lui-même, ou l'autorité qu'il aura désignée) accède **au serveur d'exploitation** et non à la console.
3. Sauvegarde de la base, arrêt du backend, puis exécution d'une commande de maintenance locale (nom indicatif `relais-admin recovery reopen-setup`) qui, **après confirmation interactive** sur le serveur : révoque toutes les sessions, supprime TOTP, Passkeys et codes de secours du propriétaire, **conserve** ses données, journalise l'opération (audit, sans secret) et rouvre l'assistant protégé par un **nouveau** `SETUP_TOKEN`.
4. Le propriétaire refait les étapes TOTP, Passkey et codes de l'assistant (réenrôlement). L'ancien jeton d'installation est invalidé.
5. Vérification : connexion complète, régénération des codes, test d'un code de secours, relecture de l'audit.

## Décisions à prendre (propriétaire)
- Qui est l'**autorité habilitée** (le propriétaire seul, ou une personne de confiance nommée) ?
- Où conserver l'enveloppe, et comment éviter que sa perte ne donne accès à un tiers (les codes seuls ne suffisent pas : le mot de passe reste nécessaire) ?
- La récupération doit-elle prévoir un délai d'attente avec notification à une adresse tierce ?
- Procédure en cas de perte du **mot de passe** (non couverte ici : la spécification ne prévoit pas de réinitialisation par e-mail).
- Exercice périodique de la procédure (fréquence).
