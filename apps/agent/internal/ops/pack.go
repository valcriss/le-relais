package ops

import (
	"archive/tar"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/valcriss/le-relais/apps/agent/internal/guard"
	"github.com/valcriss/le-relais/apps/agent/internal/safefs"
)

// PackResult décrit un fichier produit dans le répertoire de travail.
type PackResult struct {
	Name   string `json:"name"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
	Files  int    `json:"files"`
}

// Bornes des exclusions d'un empaquetage.
const (
	maxExclude    = 50
	maxExcludeLen = 200
)

func hashFile(p string) (int64, string, error) {
	f, err := os.Open(p)
	if err != nil {
		return 0, "", guard.Fail(guard.CodeNotFound)
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return 0, "", guard.Fail(guard.CodeInternal)
	}
	return n, hex.EncodeToString(h.Sum(nil)), nil
}

func validExclusions(patterns []string) error {
	if len(patterns) > maxExclude {
		return guard.Fail(guard.CodeBadJob)
	}
	for _, p := range patterns {
		if p == "" || len(p) > maxExcludeLen || strings.ContainsAny(p, "\x00\\") || strings.HasPrefix(p, "/") ||
			strings.Contains(p, "..") {
			return guard.Fail(guard.CodeBadJob)
		}
		if _, err := path.Match(p, "x"); err != nil {
			return guard.Fail(guard.CodeBadJob)
		}
	}
	return nil
}

func excluded(rel string, patterns []string) bool {
	for _, p := range patterns {
		if ok, _ := path.Match(p, rel); ok {
			return true
		}
		if ok, _ := path.Match(p, path.Base(rel)); ok {
			return true
		}
	}
	return false
}

// PackFiles archive (tar.gz) le contenu d'un répertoire d'une ressource déclarée. Liens symboliques et fichiers
// spéciaux sont ignorés (jamais suivis) ; une liste TRONQUÉE fait échouer l'opération : une archive incomplète ne
// doit jamais passer pour complète.
func PackFiles(root *safefs.Root, rel string, exclude []string, stage Stage, runID, out string, minFreeMB int) (PackResult, error) {
	res := PackResult{Name: out}
	if err := validExclusions(exclude); err != nil {
		return res, err
	}
	outPath, err := stage.File(runID, out)
	if err != nil {
		return res, err
	}
	if err := CheckFree(stage.Dir, minFreeMB, 0); err != nil {
		return res, err
	}
	f, err := os.OpenFile(outPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return res, guard.Fail(guard.CodeExists)
	}
	h := sha256.New()
	cw := &countWriter{w: io.MultiWriter(f, h)}
	gz := gzip.NewWriter(cw)
	tw := tar.NewWriter(gz)
	fail := func(e error) (PackResult, error) {
		f.Close()
		os.Remove(outPath)
		return res, e
	}
	if err := packDir(root, rel, ".", exclude, tw, &res.Files); err != nil {
		return fail(err)
	}
	if tw.Close() != nil || gz.Close() != nil || f.Sync() != nil || f.Close() != nil {
		os.Remove(outPath)
		return res, guard.Fail(guard.CodeDiskFull)
	}
	res.Bytes, res.SHA256 = cw.n, hex.EncodeToString(h.Sum(nil))
	return res, nil
}

type countWriter struct {
	w io.Writer
	n int64
}

func (c *countWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

func packDir(root *safefs.Root, abs, rel string, exclude []string, tw *tar.Writer, files *int) error {
	l, err := root.List(abs)
	if err != nil {
		return err
	}
	if l.Truncated {
		return guard.Fail(guard.CodeTooLarge)
	}
	for _, e := range l.Entries {
		erel := e.Name
		if rel != "." {
			erel = rel + "/" + e.Name
		}
		if excluded(erel, exclude) {
			continue
		}
		eabs := e.Name
		if abs != "." {
			eabs = abs + "/" + e.Name
		}
		mod := time.UnixMilli(e.ModifiedAt)
		if e.Type == "dir" {
			if err := tw.WriteHeader(&tar.Header{Typeflag: tar.TypeDir, Name: erel + "/", Mode: 0o755, ModTime: mod}); err != nil {
				return guard.Fail(guard.CodeDiskFull)
			}
			if err := packDir(root, eabs, erel, exclude, tw, files); err != nil {
				return err
			}
			continue
		}
		if err := packFile(root, eabs, erel, e.Size, mod, tw); err != nil {
			return err
		}
		*files++
	}
	return nil
}

func packFile(root *safefs.Root, abs, rel string, size int64, mod time.Time, tw *tar.Writer) error {
	f, err := root.OpenFile(abs)
	if err != nil {
		return err
	}
	defer f.Close()
	// La taille est relue sur le descripteur ouvert : un fichier qui grossit pendant la lecture est tronqué à cette taille.
	size = f.Size
	if err := tw.WriteHeader(&tar.Header{Typeflag: tar.TypeReg, Name: rel, Mode: 0o644, Size: size, ModTime: mod}); err != nil {
		return guard.Fail(guard.CodeDiskFull)
	}
	if size == 0 {
		return nil
	}
	if _, err := io.Copy(tw, f.Reader(guard.ByteRange{Start: 0, End: size - 1})); err != nil {
		return guard.Fail(guard.CodeDiskFull)
	}
	return nil
}

// Entry désigne un artefact du répertoire de travail et son chemin dans l'archive finale.
type Entry struct {
	Name  string `json:"name"`
	Stage string `json:"stage"`
}

var reserved = map[string]bool{"README.md": true, "manifest.json": true, "checksums.sha256": true}

const readme = `# Archive Le Relais

Cette archive est autonome : elle s'ouvre sans Le Relais.

- manifest.json : versions, ressources et date de production.
- checksums.sha256 : empreintes SHA-256 de chaque fichier (sha256sum -c checksums.sha256).
- Les autres répertoires contiennent les sauvegardes produites par la recette.

Aucun secret n'est inclus par défaut. Si le fichier se termine par .enc, il est chiffré (AES-256-GCM, format
RELAISENC1) : déchiffrez-le avec « relais-agent decrypt --key-file <clé> <entrée> <sortie> ».
`

// BuildArchive assemble l'archive finale (tar.gz) : README, manifest, empreintes et artefacts. Si une clé de
// 32 octets est fournie, l'archive est chiffrée et la version en clair supprimée.
func BuildArchive(stage Stage, runID, archiveName string, entries []Entry, manifest []byte, key []byte, minFreeMB int) (PackResult, error) {
	res := PackResult{}
	if !namePattern.MatchString(archiveName) {
		return res, guard.Fail(guard.CodeBadJob)
	}
	if key != nil && len(key) != KeySize {
		return res, guard.Fail(guard.CodeBadJob)
	}
	if !json.Valid(manifest) || len(manifest) > 256*1024 {
		return res, guard.Fail(guard.CodeBadJob)
	}
	type item struct {
		name, path, sum string
		size            int64
	}
	items := make([]item, 0, len(entries))
	seen := map[string]bool{}
	var total int64
	for _, e := range entries {
		n, err := guard.RelPath(e.Name)
		if err != nil || n == "." || reserved[n] || seen[n] {
			return res, guard.Fail(guard.CodeBadJob)
		}
		seen[n] = true
		p, err := stage.File(runID, e.Stage)
		if err != nil {
			return res, err
		}
		size, sum, err := hashFile(p)
		if err != nil {
			return res, err
		}
		total += size
		items = append(items, item{n, p, sum, size})
	}
	if err := CheckFree(stage.Dir, minFreeMB, total); err != nil {
		return res, err
	}
	sort.Slice(items, func(i, j int) bool { return items[i].name < items[j].name })
	var sums strings.Builder
	msum := sha256.Sum256(manifest)
	fmt.Fprintf(&sums, "%s  manifest.json\n", hex.EncodeToString(msum[:]))
	for _, it := range items {
		fmt.Fprintf(&sums, "%s  %s\n", it.sum, it.name)
	}
	plain, err := stage.File(runID, archiveName)
	if err != nil {
		return res, err
	}
	f, err := os.OpenFile(plain, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return res, guard.Fail(guard.CodeExists)
	}
	abort := func(code string) (PackResult, error) {
		f.Close()
		os.Remove(plain)
		return res, guard.Fail(code)
	}
	gz := gzip.NewWriter(f)
	tw := tar.NewWriter(gz)
	now := time.Now().UTC()
	put := func(name string, body []byte) error {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(body)), ModTime: now}); err != nil {
			return err
		}
		_, err := tw.Write(body)
		return err
	}
	if put("README.md", []byte(readme)) != nil || put("manifest.json", manifest) != nil ||
		put("checksums.sha256", []byte(sums.String())) != nil {
		return abort(guard.CodeDiskFull)
	}
	for _, it := range items {
		src, err := os.Open(it.path)
		if err != nil {
			return abort(guard.CodeNotFound)
		}
		herr := tw.WriteHeader(&tar.Header{Name: it.name, Mode: 0o644, Size: it.size, ModTime: now})
		_, cerr := io.Copy(tw, io.LimitReader(src, it.size))
		src.Close()
		if herr != nil || cerr != nil {
			return abort(guard.CodeDiskFull)
		}
	}
	if tw.Close() != nil || gz.Close() != nil || f.Sync() != nil || f.Close() != nil {
		os.Remove(plain)
		return res, guard.Fail(guard.CodeDiskFull)
	}
	final, name := plain, archiveName
	if key != nil {
		name = archiveName + ".enc"
		if final, err = encryptFile(stage, runID, plain, name, key); err != nil {
			return res, err
		}
	}
	size, sum, err := hashFile(final)
	if err != nil {
		return res, err
	}
	return PackResult{Name: name, Bytes: size, SHA256: sum, Files: len(items)}, nil
}

func encryptFile(stage Stage, runID, plain, name string, key []byte) (string, error) {
	outPath, err := stage.File(runID, name)
	if err != nil {
		return "", err
	}
	in, err := os.Open(plain)
	if err != nil {
		return "", guard.Fail(guard.CodeNotFound)
	}
	out, err := os.OpenFile(outPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		in.Close()
		return "", guard.Fail(guard.CodeExists)
	}
	eerr := Encrypt(out, in, key)
	in.Close()
	if eerr != nil || out.Sync() != nil || out.Close() != nil {
		os.Remove(outPath)
		return "", guard.Fail(guard.CodeDiskFull)
	}
	os.Remove(plain) // jamais de version en clair conservée à côté de la version chiffrée
	return outPath, nil
}
