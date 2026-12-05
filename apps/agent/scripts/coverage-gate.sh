#!/usr/bin/env bash
# Seuils de couverture de l'agent, mesurés PAR PAQUET (jamais masqués par une moyenne).
# Modules critiques « sécurité agent » : 100 % (politique locale, garde des chemins/plages/rejeu).
# Confinement des fichiers et protocole : seuil élevé (les branches restantes sont des erreurs d'E/S défensives).
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(go test -cover ./... 2>&1) || { echo "$out"; exit 1; }
echo "$out"
declare -A min=(
  [internal/guard]=100 [internal/policy]=100
  [internal/safefs]=90 [internal/console]=95 [internal/runner]=95
  [internal/ops]=90 [internal/identity]=90 [internal/sysinfo]=100 [cmd/agent]=85
)
fail=0
for pkg in "${!min[@]}"; do
  pct=$(echo "$out" | awk -v p="/$pkg" 'index($2, p) && /coverage:/ { for (i = 1; i <= NF; i++) if ($i == "coverage:") { v = $(i + 1); sub("%", "", v); print v } }' | head -1)
  if [ -z "$pct" ]; then echo "Couverture introuvable pour $pkg" >&2; fail=1; continue; fi
  if awk -v a="$pct" -v b="${min[$pkg]}" 'BEGIN { exit !(a + 0 < b + 0) }'; then
    echo "Couverture insuffisante pour $pkg : ${pct}% < ${min[$pkg]}%" >&2
    fail=1
  fi
done
exit $fail
