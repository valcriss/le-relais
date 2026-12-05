# ADR 0012 — Mesure de couverture de l'agent Go

Statut : accepté (validé par le propriétaire le 5 décembre 2026).

## Contexte
`go test -cover` mesure les statements, pas les branches ; l'exigence est lignes 85 % / branches 80 %, et 100 % sur la sécurité de l'agent.

## Proposition
Utiliser `go test` pour les statements (seuil bloquant en CI dès l'ajout de code métier) et évaluer un outil de couverture de conditions (ex. `gobco`) pour les modules critiques avant le lot 6. Tant que cet outil n'est pas retenu, ne pas affirmer que statements = branches. En lot 0, `make test-unit` affiche la couverture Go sans seuil.
