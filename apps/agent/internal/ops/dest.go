package ops

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"

	"github.com/valcriss/le-relais/apps/agent/internal/guard"
)

// archivePattern : les seuls noms que l'agent dépose, vérifie ou supprime dans une destination.
var archivePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.tar\.gz(\.enc)?$`)

// ValidArchiveName indique si le nom désigne une archive Le Relais.
func ValidArchiveName(name string) bool { return archivePattern.MatchString(name) }

// Put copie un fichier du répertoire de travail vers une destination (répertoire d'une ressource « archives »),
// de façon atomique (écriture temporaire puis renommage), sans jamais écraser une archive existante, puis relit
// la copie pour en vérifier l'empreinte.
func Put(destDir string, src string, name string, wantSHA string, minFreeMB int) (PackResult, error) {
	res := PackResult{Name: name}
	if !ValidArchiveName(name) {
		return res, guard.Fail(guard.CodeBadJob)
	}
	in, err := os.Open(src)
	if err != nil {
		return res, guard.Fail(guard.CodeNotFound)
	}
	defer in.Close()
	st, err := in.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return res, guard.Fail(guard.CodeNotRegular)
	}
	if err := CheckFree(destDir, minFreeMB, st.Size()); err != nil {
		return res, err
	}
	root, err := os.OpenRoot(destDir)
	if err != nil {
		return res, guard.Fail(guard.CodeUnavailable)
	}
	defer root.Close()
	if _, err := root.Lstat(name); err == nil {
		return res, guard.Fail(guard.CodeExists)
	}
	tmp := "." + name + ".part"
	out, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return res, guard.Fail(guard.CodeUnavailable)
	}
	h := sha256.New()
	n, cerr := io.Copy(io.MultiWriter(out, h), in)
	if cerr != nil || out.Sync() != nil || out.Close() != nil {
		root.Remove(tmp)
		return res, guard.Fail(guard.CodeDiskFull)
	}
	sum := hex.EncodeToString(h.Sum(nil))
	if wantSHA != "" && sum != wantSHA {
		root.Remove(tmp)
		return res, guard.Fail(guard.CodeIntegrity)
	}
	if err := os.Rename(filepath.Join(destDir, tmp), filepath.Join(destDir, name)); err != nil {
		root.Remove(tmp)
		return res, guard.Fail(guard.CodeUnavailable)
	}
	// Relecture de la copie finale : l'empreinte écrite doit être celle qui est lue.
	size, back, err := hashIn(root, name)
	if err != nil || back != sum || size != n {
		root.Remove(name)
		return res, guard.Fail(guard.CodeIntegrity)
	}
	res.Bytes, res.SHA256 = n, sum
	return res, nil
}

func hashIn(root *os.Root, name string) (int64, string, error) {
	f, err := root.Open(name)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	return n, hex.EncodeToString(h.Sum(nil)), err
}

// VerifyResult est le résultat d'un contrôle de présence, de taille et d'empreinte.
type VerifyResult struct {
	Present bool   `json:"present"`
	Bytes   int64  `json:"bytes"`
	SHA256  string `json:"sha256"`
	Match   bool   `json:"match"`
}

// Verify relit une archive d'une destination et compare son empreinte à celle attendue.
func Verify(destDir, name, wantSHA string) (VerifyResult, error) {
	var res VerifyResult
	if !ValidArchiveName(name) {
		return res, guard.Fail(guard.CodeBadJob)
	}
	root, err := os.OpenRoot(destDir)
	if err != nil {
		return res, guard.Fail(guard.CodeUnavailable)
	}
	defer root.Close()
	size, sum, err := hashIn(root, name)
	if errors.Is(err, fs.ErrNotExist) {
		return res, nil
	}
	if err != nil {
		return res, guard.Fail(guard.CodeUnavailable)
	}
	return VerifyResult{Present: true, Bytes: size, SHA256: sum, Match: sum == wantSHA}, nil
}

// Remove supprime une archive d'une destination (rétention) ; absente = déjà supprimée.
func Remove(destDir, name string) error {
	if !ValidArchiveName(name) {
		return guard.Fail(guard.CodeBadJob)
	}
	root, err := os.OpenRoot(destDir)
	if err != nil {
		return guard.Fail(guard.CodeUnavailable)
	}
	defer root.Close()
	if err := root.Remove(name); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return guard.Fail(guard.CodeUnavailable)
	}
	return nil
}
