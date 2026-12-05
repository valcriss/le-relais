// Package safefs lit un répertoire déclaré par la politique, en lecture seule et CONFINÉ à sa racine : la
// résolution passe par os.Root, qui refuse toute sortie de la racine (« .. », lien symbolique pointant dehors).
package safefs

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/valcriss/le-relais/apps/agent/internal/guard"
)

// Bornes d'une liste : au-delà, la liste est tronquée et la console en est informée.
// MaxEntries est le nombre maximal d'entrées d'une liste (variable : abaissée dans les tests).
var MaxEntries = 5000

const (
	maxSniffedList = 1000
	headSize       = 512
)

// Entry est une entrée de répertoire exposée à la console (jamais de chemin absolu).
type Entry struct {
	Name       string `json:"name"`
	Type       string `json:"type"` // « dir » ou « file »
	Size       int64  `json:"size"`
	ModifiedAt int64  `json:"modifiedAt"` // millisecondes depuis l'époque Unix
	SniffOK    bool   `json:"sniffOk"`
}

// Listing est le résultat d'une liste de répertoire.
type Listing struct {
	Entries   []Entry `json:"entries"`
	Truncated bool    `json:"truncated"`
}

// Root est un répertoire racine ouvert (confinement).
type Root struct{ r *os.Root }

// Open ouvre la racine ; un échec (absente, démontée) rend la ressource indisponible, sans détail.
func Open(dir string) (*Root, error) {
	r, err := os.OpenRoot(dir)
	if err != nil {
		return nil, guard.Fail(guard.CodeUnavailable)
	}
	return &Root{r: r}, nil
}

// Close libère la racine.
func (r *Root) Close() error { return r.r.Close() }

// mapErr traduit une erreur du système de fichiers en code stable, sans détail du serveur cible.
func mapErr(err error) error {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return guard.Fail(guard.CodeNotFound)
	case errors.Is(err, fs.ErrPermission):
		return guard.Fail(guard.CodeForbiddenPath)
	default:
		// Sortie de racine (os.Root), nom invalide, boucle de liens, etc.
		return guard.Fail(guard.CodeForbiddenPath)
	}
}

// Lstat décrit l'entrée sans suivre un lien final : liens symboliques, périphériques et tubes ne sont jamais servis.
func (r *Root) lstat(rel string) (fs.FileInfo, error) {
	info, err := r.r.Lstat(filepath.FromSlash(rel))
	if err != nil {
		return nil, mapErr(err)
	}
	return info, nil
}

// List énumère un répertoire : sous-répertoires et fichiers ordinaires uniquement, triés par nom.
func (r *Root) List(rel string) (*Listing, error) {
	info, err := r.lstat(rel)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, guard.Fail(guard.CodeNotFound)
	}
	dir, err := r.r.Open(filepath.FromSlash(rel))
	if err != nil {
		return nil, mapErr(err)
	}
	defer dir.Close()
	names, err := dir.ReadDir(-1)
	if err != nil {
		return nil, mapErr(err)
	}
	sort.Slice(names, func(i, j int) bool { return names[i].Name() < names[j].Name() })
	out := &Listing{Entries: []Entry{}}
	sniffed := 0
	for _, d := range names {
		fi, err := d.Info()
		if err != nil || (!fi.IsDir() && !fi.Mode().IsRegular()) {
			continue // liens, sockets, tubes, périphériques : jamais exposés
		}
		if len(out.Entries) >= MaxEntries {
			out.Truncated = true
			break
		}
		e := Entry{Name: d.Name(), Type: "file", Size: fi.Size(), ModifiedAt: fi.ModTime().UnixMilli()}
		if fi.IsDir() {
			e.Type, e.Size = "dir", 0
		} else if SniffRelevant(e.Name) && sniffed < maxSniffedList {
			sniffed++
			e.SniffOK = r.sniffFile(joinRel(rel, e.Name), e.Name)
		}
		out.Entries = append(out.Entries, e)
	}
	return out, nil
}

func joinRel(dir, name string) string {
	if dir == "." {
		return name
	}
	return dir + "/" + name
}

func (r *Root) sniffFile(rel, name string) bool {
	f, err := r.r.Open(filepath.FromSlash(rel))
	if err != nil {
		return false
	}
	defer f.Close()
	head := make([]byte, headSize)
	n, _ := io.ReadFull(f, head)
	return SniffOK(name, head[:n])
}

// File est un fichier ordinaire ouvert en lecture seule.
type File struct {
	f    *os.File
	Size int64
	Name string
}

// OpenFile ouvre un fichier ORDINAIRE (jamais un répertoire, un lien, un tube ni un périphérique).
func (r *Root) OpenFile(rel string) (*File, error) {
	if rel == "." {
		return nil, guard.Fail(guard.CodeNotRegular)
	}
	info, err := r.lstat(rel)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, guard.Fail(guard.CodeNotRegular)
	}
	f, err := r.r.OpenFile(filepath.FromSlash(rel), os.O_RDONLY|nonBlock, 0)
	if err != nil {
		return nil, mapErr(err)
	}
	// Revérification sur le descripteur ouvert : le fichier a pu être remplacé entre le contrôle et l'ouverture.
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		f.Close()
		return nil, guard.Fail(guard.CodeNotRegular)
	}
	return &File{f: f, Size: st.Size(), Name: filepath.Base(filepath.FromSlash(rel))}, nil
}

// Close ferme le fichier.
func (f *File) Close() error { return f.f.Close() }

// Reader retourne un lecteur borné sur [start, end] (bornes incluses).
func (f *File) Reader(r guard.ByteRange) io.Reader {
	return io.NewSectionReader(f.f, r.Start, r.End-r.Start+1)
}

// Head lit les premiers octets du fichier (signature).
func (f *File) Head() []byte {
	head := make([]byte, headSize)
	n, _ := f.f.ReadAt(head, 0)
	return head[:n]
}

// ReadAll lit le fichier en mémoire, au plus `limit` octets (au-delà : « too_large »).
func (f *File) ReadAll(limit int64) ([]byte, error) {
	if f.Size > limit {
		return nil, guard.Fail(guard.CodeTooLarge)
	}
	b, err := io.ReadAll(io.NewSectionReader(f.f, 0, f.Size))
	if err != nil {
		return nil, guard.Fail(guard.CodeInternal)
	}
	return b, nil
}

// Extension en minuscules, sans point.
func ext(name string) string {
	i := strings.LastIndex(name, ".")
	if i < 0 {
		return ""
	}
	return strings.ToLower(name[i+1:])
}
