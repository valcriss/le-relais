# Fichiers, documents et galerie

Deux modes : dépôt interne chiffré au repos et références distantes via agent. Plusieurs sources nommées par dossier, affichées séparément. Sources distantes explicitement déclarées localement, lecture seule. Aucun accès libre au système de fichiers, vérifier confinement réel et liens symboliques, fichiers spéciaux et changements concurrents. Aucun secret dans chemin exposé.

## Fonctions
Navigation fichiers/répertoires, aperçu PDF/images/texte/Markdown/audio/vidéo compatibles ; Office et archives en téléchargement. Galerie photos/vidéos avec miniatures à la demande, plein écran, navigation par répertoire, originaux ; pas de reconnaissance faciale. Sélection multiple, fichier, répertoire et dossier complet sous archive ; streaming sans chargement mémoire complet et reprise des téléchargements par Range. Si chiffrement interne, définir format permettant accès par blocs authentifiés ou préparation sécurisée pour Range.

## Sécurité
Fichiers internes hors webroot, chiffrement obligatoire, clé hors DB, TLS, autorisation à chaque lecture et miniature, aucun lien public permanent. Valider type/taille, nom, contenu actif, désinfecter Markdown/HTML, servir fichiers non sûrs en attachment. Admin seul dépose, renomme, supprime interne ; référents voir/télécharger uniquement, aucun dépôt même sur tâche. Aucun utilisateur ne modifie les fichiers distants via Le Relais.

## Disponibilité
Agent absent : indiquer état, dernière disponibilité, instructions alternatives et hébergeur ; documents internes accessibles. Limites de taille/espace et nettoyage temporaires. Tests de traversal, symlink, téléchargement interrompu, fichier volumineux, ACL, miniature et panne agent.

> Implémentation (lot 3) : voir [ADR 0016](adr/0016-dossiers-acl-documents.md) et les routes de `docs/20-api.md`.
