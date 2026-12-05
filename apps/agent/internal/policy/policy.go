// Package policy charge la politique LOCALE de l'agent : l'ensemble des ressources exposées à la console.
//
// La politique est un fichier lu au démarrage, jamais modifiable à distance : la console ne peut ni ajouter une
// ressource, ni changer un chemin racine. Elle désigne les ressources par identifiant ; les chemins du serveur
// cible ne quittent jamais l'agent.
package policy

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// KindFiles est le seul type de ressource du lot 6 (lecture seule d'un répertoire).
const KindFiles = "files"

var idPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// Resource est un répertoire exposé en lecture seule.
type Resource struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	Label string `json:"label"`
	Root  string `json:"root"`
}

// Policy est la liste immuable des ressources déclarées par l'opérateur de l'agent.
type Policy struct {
	Resources []Resource `json:"resources"`
}

// Load lit et valide un fichier de politique. Tout champ inconnu est refusé (pas de configuration silencieusement ignorée).
func Load(path string) (*Policy, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("politique illisible : %w", err)
	}
	return Parse(raw)
}

// Parse valide une politique au format JSON.
func Parse(raw []byte) (*Policy, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var p Policy
	if err := dec.Decode(&p); err != nil {
		return nil, fmt.Errorf("politique invalide : %w", err)
	}
	if dec.More() {
		return nil, errors.New("politique invalide : contenu après l'objet")
	}
	if len(p.Resources) == 0 {
		return nil, errors.New("politique invalide : aucune ressource déclarée")
	}
	seen := map[string]bool{}
	for i := range p.Resources {
		r := &p.Resources[i]
		if !idPattern.MatchString(r.ID) {
			return nil, fmt.Errorf("ressource %d : identifiant invalide", i+1)
		}
		if seen[r.ID] {
			return nil, fmt.Errorf("ressource %q déclarée deux fois", r.ID)
		}
		seen[r.ID] = true
		if r.Kind != KindFiles {
			return nil, fmt.Errorf("ressource %q : type %q non pris en charge", r.ID, r.Kind)
		}
		r.Label = strings.TrimSpace(r.Label)
		if r.Label == "" || len(r.Label) > 100 {
			return nil, fmt.Errorf("ressource %q : libellé requis (100 caractères au plus)", r.ID)
		}
		if !filepath.IsAbs(r.Root) {
			return nil, fmt.Errorf("ressource %q : la racine doit être un chemin absolu", r.ID)
		}
		r.Root = filepath.Clean(r.Root)
	}
	return &p, nil
}

// Find retourne la ressource déclarée localement portant cet identifiant.
func (p *Policy) Find(id string) (Resource, bool) {
	for _, r := range p.Resources {
		if r.ID == id {
			return r, true
		}
	}
	return Resource{}, false
}
