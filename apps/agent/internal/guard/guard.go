// Package guard regroupe les contrôles de sécurité indépendants du système de fichiers : validation des chemins
// relatifs, plages d'octets et protection contre le rejeu des ordres.
package guard

import (
	"errors"
	"strings"
	"sync"
	"time"
)

// Codes d'erreur renvoyés à la console (stables, sans détail sur le serveur cible).
const (
	CodeForbiddenPath = "forbidden_path"
	CodeNotFound      = "not_found"
	CodeNotRegular    = "not_regular"
	CodeRange         = "range_not_satisfiable"
	CodeTooLarge      = "too_large"
	CodeUnavailable   = "resource_unavailable"
	CodeReplay        = "replay"
	CodeExpired       = "expired"
	CodeBadJob        = "bad_job"
	CodeInternal      = "internal"
	CodeDiskFull      = "disk_full"
	CodeTimeout       = "timeout"
	CodeIntegrity     = "integrity_failed"
	CodeExists        = "already_exists"
)

// Error porte un code stable destiné à la console.
type Error struct{ Code string }

func (e *Error) Error() string { return e.Code }

// Fail construit une erreur à code stable.
func Fail(code string) error { return &Error{Code: code} }

// CodeOf extrait le code d'une erreur (« internal » pour toute erreur inattendue : aucun détail n'est transmis).
func CodeOf(err error) string {
	var e *Error
	if errors.As(err, &e) {
		return e.Code
	}
	return CodeInternal
}

// MaxPathLen et MaxSegmentLen bornent les chemins relatifs acceptés.
const (
	MaxPathLen    = 1024
	MaxSegmentLen = 255
)

// RelPath valide un chemin RELATIF à la racine d'une ressource et le retourne sous forme canonique
// (séparateur « / », sans « . » ni segment vide). Chemin vide = racine (« . »). Tout chemin absolu, toute remontée
// (« .. »), antislash, octet nul ou longueur excessive est refusé : la console ne peut pas désigner un chemin hors racine.
func RelPath(raw string) (string, error) {
	if len(raw) > MaxPathLen || strings.ContainsAny(raw, "\x00\\") || strings.HasPrefix(raw, "/") {
		return "", Fail(CodeForbiddenPath)
	}
	var out []string
	for _, seg := range strings.Split(raw, "/") {
		switch {
		case seg == "" || seg == ".":
			continue
		case seg == ".." || len(seg) > MaxSegmentLen:
			return "", Fail(CodeForbiddenPath)
		}
		out = append(out, seg)
	}
	if len(out) == 0 {
		return ".", nil
	}
	return strings.Join(out, "/"), nil
}

// ByteRange est une plage d'octets résolue, bornes incluses.
type ByteRange struct{ Start, End int64 }

// ParseRange résout un en-tête « bytes=a-b », « bytes=a- » ou « bytes=-n » contre la taille réelle du fichier.
// Une chaîne vide désigne le fichier entier. Les plages multiples et les plages hors fichier sont refusées.
func ParseRange(header string, size int64) (r ByteRange, partial bool, err error) {
	if header == "" {
		if size == 0 {
			return ByteRange{}, false, nil
		}
		return ByteRange{0, size - 1}, false, nil
	}
	spec, ok := strings.CutPrefix(header, "bytes=")
	first, last, found := strings.Cut(spec, "-")
	if !ok || !found || (first == "" && last == "") || size == 0 {
		return ByteRange{}, false, Fail(CodeRange)
	}
	a, okA := digits(first)
	b, okB := digits(last)
	if !okA || !okB {
		return ByteRange{}, false, Fail(CodeRange)
	}
	switch {
	case first == "": // suffixe : n derniers octets
		if b == 0 {
			return ByteRange{}, false, Fail(CodeRange)
		}
		r = ByteRange{max(size-b, 0), size - 1}
	case last == "":
		r = ByteRange{a, size - 1}
	default:
		r = ByteRange{a, min(b, size-1)}
	}
	if r.Start >= size || r.End < r.Start {
		return ByteRange{}, false, Fail(CodeRange)
	}
	return r, true, nil
}

// digits convertit une suite de chiffres (éventuellement vide → 0) sans débordement.
func digits(s string) (int64, bool) {
	var n int64
	for _, c := range s {
		if c < '0' || c > '9' || n > (1<<53) {
			return 0, false
		}
		n = n*10 + int64(c-'0')
	}
	return n, true
}

// Replay mémorise les identifiants d'ordres déjà exécutés : un ordre rejoué ou expiré est refusé.
type Replay struct {
	mu   sync.Mutex
	seen map[string]time.Time
	now  func() time.Time
	max  int
}

// NewReplay crée un détecteur de rejeu (horloge injectable, mémoire bornée).
func NewReplay(now func() time.Time, max int) *Replay {
	return &Replay{seen: map[string]time.Time{}, now: now, max: max}
}

// Admit accepte un ordre une seule fois, jusqu'à son échéance. Identifiant vide, échéance illisible, ordre expiré
// (ou échéance trop lointaine) et ordre déjà vu sont refusés.
func (r *Replay) Admit(id, expiresAt string) error {
	if id == "" || len(id) > 64 {
		return Fail(CodeBadJob)
	}
	exp, err := time.Parse(time.RFC3339, expiresAt)
	if err != nil {
		return Fail(CodeBadJob)
	}
	now := r.now()
	if !exp.After(now) {
		return Fail(CodeExpired)
	}
	if exp.After(now.Add(10 * time.Minute)) {
		return Fail(CodeBadJob)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for k, v := range r.seen {
		if !v.After(now) {
			delete(r.seen, k)
		}
	}
	if _, dup := r.seen[id]; dup {
		return Fail(CodeReplay)
	}
	if len(r.seen) >= r.max {
		return Fail(CodeBadJob)
	}
	r.seen[id] = exp
	return nil
}
