// Package ops regroupe les opérations de sauvegarde exécutées par l'agent : commandes locales préautorisées,
// empaquetage de fichiers, construction d'archives (chiffrées ou non) et dépôt vers une destination locale.
//
// Chaque opération travaille dans un répertoire de TRAVAIL (staging) propre à une exécution, que la console ne
// désigne que par un identifiant d'exécution validé : aucun chemin du serveur cible ne quitte l'agent.
package ops

import (
	"os"
	"path/filepath"
	"regexp"

	"github.com/valcriss/le-relais/apps/agent/internal/guard"
	"github.com/valcriss/le-relais/apps/agent/internal/sysinfo"
)

var (
	runIDPattern = regexp.MustCompile(`^[a-f0-9-]{8,64}$`)
	namePattern  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$`)
)

// Stage est le répertoire de travail de l'agent (privé : 0700).
type Stage struct{ Dir string }

// RunDir valide l'identifiant d'exécution et crée son répertoire de travail.
func (s Stage) RunDir(runID string) (string, error) {
	if !runIDPattern.MatchString(runID) {
		return "", guard.Fail(guard.CodeBadJob)
	}
	dir := filepath.Join(s.Dir, runID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", guard.Fail(guard.CodeInternal)
	}
	return dir, nil
}

// File désigne un fichier PLAT du répertoire de travail (nom validé : ni séparateur, ni remontée).
func (s Stage) File(runID, name string) (string, error) {
	dir, err := s.RunDir(runID)
	if err != nil {
		return "", err
	}
	if !namePattern.MatchString(name) {
		return "", guard.Fail(guard.CodeBadJob)
	}
	return filepath.Join(dir, name), nil
}

// Clean supprime le répertoire de travail d'une exécution (finalisation, toujours tentée).
func (s Stage) Clean(runID string) error {
	if !runIDPattern.MatchString(runID) {
		return guard.Fail(guard.CodeBadJob)
	}
	if err := os.RemoveAll(filepath.Join(s.Dir, runID)); err != nil {
		return guard.Fail(guard.CodeInternal)
	}
	return nil
}

const mib = 1 << 20

// CheckFree refuse l'opération si l'espace libre du volume, diminué de `need`, passe sous le minimum de la
// politique : on ne risque pas de saturer le disque d'un serveur de production. Espace inconnu : on poursuit.
func CheckFree(dir string, minFreeMB int, need int64) error {
	// Jamais de création ici : une destination absente (volume démonté) ne doit pas être recréée sur le disque système.
	free := sysinfo.FreeBytes(dir)
	if free != nil && *free-need < int64(minFreeMB)*mib {
		return guard.Fail(guard.CodeDiskFull)
	}
	return nil
}
