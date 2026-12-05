# Personnes de confiance

Profil : prénom, nom, libellé familial/technique/libre, téléphone facultatif, plusieurs emails vérifiés individuellement, message d'accueil personnalisé et visibilité des coordonnées aux autres référents. Pas de compte classique ni de mot de passe. Les contacts professionnels sont distincts et ne reçoivent aucun accès implicite.

## Liens
Un lien distinct par adresse, token aléatoire 256 bits minimum, hash côté base, aucune expiration calendaire. Envoi individuel sur chaque adresse au moment de l'activation, sans exposer les autres adresses. L'échec d'une adresse n'empêche pas les autres. Lien révocable et régénérable par admin. Un lien non révoqué peut redevenir utilisable lors d'une activation future. Aucun accès hors plan actif, pendant maintenance ou verrouillage. Échange contre session et redirection URL nettoyée ; GET sans action opérationnelle, pas de ressources externes sur page de token, Referrer-Policy no-referrer. Les modalités de réexpédition d'un token hashé doivent être résolues sans le stocker en clair (rotation ou stockage chiffré séparé à spécifier).

## Sessions
24h maximum, 60 min inactivité, multi-appareils, déconnexion, révocation immédiate. Vérification complémentaire par OTP email pour opérations sensibles (arrêt/redémarrage, téléchargement BDD, partage externe), sur adresse associée vérifiée. Le code court expire, est limité en tentatives et lié à la session/action ; paramètres précis à fixer. Ne protège pas d'une boîte compromise. Les liens ne sont jamais affichés dans les exports documentaires ni les logs.

## Acceptation
Lien permanent valide après plusieurs années si actif/non révoqué, refus avant activation, révocation d'une adresse sans affecter les autres, refus de session après désactivation, OTP invalide/rejoué, emails multiples, scanner de liens sans effet, aucun vrai lien en simulation.

## Implémentation (lot 5, ADR 0018 proposé)
Les modalités de réexpédition du lien sont résolues par une copie du jeton **scellée** par le trousseau (hash HMAC pour la recherche) : le même lien est renvoyé à chaque activation, jamais affiché ni journalisé. OTP : 6 chiffres, 10 min, 5 essais, 30 s entre envois, lié à la session et à l'action ; seule action câblée : l'export documentaire. Voir [ADR 0018](adr/0018-referents-liens-taches-exports.md) pour les règles à valider.
