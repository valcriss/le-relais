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

// Types de ressource : « files » (répertoire lu en lecture seule), « archives » (répertoire de destination où
// l'agent dépose des archives, lues et supprimées seulement par leur nom).
const (
	KindFiles    = "files"
	KindArchives = "archives"
)

// Bornes et valeurs par défaut des commandes locales.
const (
	DefaultTimeoutSec  = 600
	MaxTimeoutSec      = 7200
	DefaultMaxOutputMB = 20480
	DefaultMinFreeMB   = 512
)

var idPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// Resource est un répertoire exposé en lecture seule.
type Resource struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	Label string `json:"label"`
	Root  string `json:"root"`
}

// Command est une commande LOCALE préautorisée : exécutable et arguments FIXES, décidés par l'opérateur de
// l'agent. La console ne choisit que l'identifiant ; elle ne peut ni ajouter, ni modifier un argument.
type Command struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	// Argv : chemin absolu de l'exécutable puis arguments fixes (jamais d'interpréteur de shell implicite).
	Argv []string `json:"argv"`
	// Env : variables fixes ; EnvFile : fichier local KEY=VALUE (secrets de la base, jamais transmis à la console).
	Env        map[string]string `json:"env"`
	EnvFile    string            `json:"envFile"`
	TimeoutSec int               `json:"timeoutSec"`
	// Disruptive : la commande interrompt un service (arrêt, redémarrage) : confirmation renforcée côté console.
	Disruptive bool `json:"disruptive"`
	// Output : « stdout » (sortie standard conservée comme artefact, ex. un dump) ou « none ».
	Output      string `json:"output"`
	MaxOutputMB int    `json:"maxOutputMB"`
}

// Policy est la liste immuable des ressources et commandes déclarées par l'opérateur de l'agent.
type Policy struct {
	Resources []Resource `json:"resources"`
	Commands  []Command  `json:"commands"`
	// MinFreeMB : espace libre minimal exigé avant toute opération qui écrit (défaut 512 Mo).
	MinFreeMB int `json:"minFreeMB"`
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
	if len(p.Resources) == 0 && len(p.Commands) == 0 {
		return nil, errors.New("politique invalide : aucune ressource ni commande déclarée")
	}
	if p.MinFreeMB < 0 {
		return nil, errors.New("politique invalide : minFreeMB négatif")
	}
	if p.MinFreeMB == 0 {
		p.MinFreeMB = DefaultMinFreeMB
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
		if r.Kind != KindFiles && r.Kind != KindArchives {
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
	for i := range p.Commands {
		if err := checkCommand(&p.Commands[i], i, seen); err != nil {
			return nil, err
		}
	}
	return &p, nil
}

var envName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)

// checkCommand valide une commande locale et applique ses valeurs par défaut. Les identifiants de commandes
// partagent l'espace des identifiants de ressources (la console les désigne de la même façon).
func checkCommand(c *Command, i int, seen map[string]bool) error {
	if !idPattern.MatchString(c.ID) {
		return fmt.Errorf("commande %d : identifiant invalide", i+1)
	}
	if seen[c.ID] {
		return fmt.Errorf("identifiant %q déclaré deux fois", c.ID)
	}
	seen[c.ID] = true
	c.Label = strings.TrimSpace(c.Label)
	if c.Label == "" || len(c.Label) > 100 {
		return fmt.Errorf("commande %q : libellé requis (100 caractères au plus)", c.ID)
	}
	if len(c.Argv) == 0 || len(c.Argv) > 64 || !filepath.IsAbs(c.Argv[0]) {
		return fmt.Errorf("commande %q : argv doit commencer par un chemin absolu (64 éléments au plus)", c.ID)
	}
	for _, a := range c.Argv {
		if strings.ContainsRune(a, 0) || len(a) > 4096 {
			return fmt.Errorf("commande %q : argument invalide", c.ID)
		}
	}
	for k, v := range c.Env {
		if !envName.MatchString(k) || strings.ContainsRune(v, 0) {
			return fmt.Errorf("commande %q : variable d'environnement invalide", c.ID)
		}
	}
	if c.EnvFile != "" && !filepath.IsAbs(c.EnvFile) {
		return fmt.Errorf("commande %q : envFile doit être un chemin absolu", c.ID)
	}
	if c.TimeoutSec == 0 {
		c.TimeoutSec = DefaultTimeoutSec
	}
	if c.TimeoutSec < 1 || c.TimeoutSec > MaxTimeoutSec {
		return fmt.Errorf("commande %q : timeoutSec hors limites (1 à %d)", c.ID, MaxTimeoutSec)
	}
	switch c.Output {
	case "":
		c.Output = "none"
	case "none", "stdout":
	default:
		return fmt.Errorf("commande %q : output doit être « stdout » ou « none »", c.ID)
	}
	if c.MaxOutputMB < 0 {
		return fmt.Errorf("commande %q : maxOutputMB négatif", c.ID)
	}
	if c.MaxOutputMB == 0 {
		c.MaxOutputMB = DefaultMaxOutputMB
	}
	return nil
}

// FindCommand retourne la commande locale portant cet identifiant.
func (p *Policy) FindCommand(id string) (Command, bool) {
	for _, c := range p.Commands {
		if c.ID == id {
			return c, true
		}
	}
	return Command{}, false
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
