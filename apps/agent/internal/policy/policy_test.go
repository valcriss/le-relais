package policy

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func abs(t *testing.T) string {
	t.Helper()
	return filepath.ToSlash(t.TempDir())
}

func TestParseValid(t *testing.T) {
	dir := abs(t)
	p, err := Parse([]byte(`{"resources":[{"id":"docs","kind":"files","label":"  Documents  ","root":"` + dir + `/"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	r, ok := p.Find("docs")
	if !ok || r.Label != "Documents" || r.Root != filepath.Clean(dir) {
		t.Fatalf("ressource inattendue : %+v", r)
	}
	if _, ok := p.Find("autre"); ok {
		t.Error("une ressource non déclarée ne doit pas exister")
	}
}

func TestParseInvalid(t *testing.T) {
	dir := abs(t)
	res := func(s string) string { return `{"resources":[` + s + `]}` }
	one := func(id, kind, label, root string) string {
		return `{"id":"` + id + `","kind":"` + kind + `","label":"` + label + `","root":"` + root + `"}`
	}
	cases := map[string]string{
		"vide":             ``,
		"json invalide":    `{`,
		"aucune ressource": `{"resources":[]}`,
		"champ inconnu":    `{"resources":[],"shell":"bash"}`,
		"champ ressource":  res(`{"id":"a","kind":"files","label":"A","root":"` + dir + `","cmd":"ls"}`),
		"contenu final":    res(one("a", "files", "A", dir)) + `{}`,
		"id majuscule":     res(one("Docs", "files", "A", dir)),
		"id vide":          res(one("", "files", "A", dir)),
		"id trop long":     res(one(strings.Repeat("a", 65), "files", "A", dir)),
		"doublon":          res(one("a", "files", "A", dir) + `,` + one("a", "files", "B", dir)),
		"type docker":      res(one("a", "docker", "A", dir)),
		"libellé vide":     res(one("a", "files", "  ", dir)),
		"libellé long":     res(one("a", "files", strings.Repeat("é", 100), dir)),
		"racine relative":  res(one("a", "files", "A", "data/docs")),
	}
	for name, raw := range cases {
		if _, err := Parse([]byte(raw)); err == nil {
			t.Errorf("%s : refus attendu", name)
		}
	}
}

func TestLoad(t *testing.T) {
	dir := abs(t)
	file := filepath.Join(t.TempDir(), "policy.json")
	if err := os.WriteFile(file, []byte(`{"resources":[{"id":"a","kind":"files","label":"A","root":"`+dir+`"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(file); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(filepath.Join(t.TempDir(), "absent.json")); err == nil {
		t.Error("fichier absent")
	}
}
