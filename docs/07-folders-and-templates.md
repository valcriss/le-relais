# Dossiers et templates

## Socle commun
Arborescence libre, dossiers racines et sous-dossiers ; nom, description, icône, ordre, instructions Markdown, contacts, pièces jointes, tâches, priorité, date de modification et de dernière vérification, références Bitwarden. Un seul template choisi à la création, immuable. Templates intégrés au code, versionnés, aucun éditeur de templates. Tous acceptent des descendants.

| Template | Champs et fonctions spécifiques |
|---|---|
| Générique | Organisation, instructions générales |
| Serveur | Hébergeur, référence contrat, agent, ressources déclarées, procédures, état et recettes |
| Application | URL, technologie, serveur/agent, ressources BDD/volumes/fichiers/Compose/Git, installation/restauration/migration, contacts et recettes |
| Documents | Sources locales/distantes, prévisualisation, téléchargement |
| Photos et vidéos | Sources, galerie, miniatures, lecture compatible navigateur, originaux |
| Nom de domaine | Registrar, propriétaire, expiration, renouvellement, DNS, procédure transfert, export DNS si possible, aucune mutation automatique |
| Compte numérique | Fournisseur, référence Bitwarden, fermeture ou transfert manuel |
| Contrat et abonnement | Fournisseur, montant/devise/périodicité, échéance, procédure résiliation |
| Message personnel | Texte Markdown et destinataires via ACL racine |
| Sauvegarde | Sources, localisation, procédure récupération et recettes |

## Contacts et procédures
Annuaire global admin : nom, entreprise, rôle, emails, téléphone, adresse facultative, notes. Association plusieurs-à-plusieurs aux dossiers avec rôle/priorité/circonstances de contact ; exposition uniquement via associations autorisées. Procédures libres Markdown : installation, restauration, administration, maintenance, dépannage, migration, arrêt. Dates de modification/vérification. Documents techniques exportables sans consignes privées ; export de continuité distinct inclut contacts/documents autorisés.

## Acceptation
CRUD admin, ordre et déplacement sans cycle, template non modifiable, champs validés par type, recherche ACL, contacts partagés sans fuite, prévisualisation Markdown sûre, aucun changement de fiche par référent.

> Implémentation (lot 3) : voir [ADR 0016](adr/0016-dossiers-acl-documents.md) et les routes de `docs/20-api.md`.
