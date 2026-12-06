package policy

import (
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func cmdJSON(t *testing.T, extra string) string {
	t.Helper()
	exe := filepath.ToSlash(filepath.Join(t.TempDir(), "outil"))
	return `{"commands":[{"id":"dump","label":" Dump ","argv":["` + exe + `","-x"]` + extra + `}]}`
}

func TestParseCommandsValid(t *testing.T) {
	p, err := Parse([]byte(cmdJSON(t, `,"output":"stdout","disruptive":true,"env":{"PGDATABASE":"app"}`)))
	if err != nil {
		t.Fatal(err)
	}
	c, ok := p.FindCommand("dump")
	if !ok || c.Label != "Dump" || !c.Disruptive || c.Output != "stdout" {
		t.Fatalf("commande inattendue : %+v", c)
	}
	if c.TimeoutSec != DefaultTimeoutSec || c.MaxOutputMB != DefaultMaxOutputMB || p.MinFreeMB != DefaultMinFreeMB {
		t.Errorf("valeurs par défaut non appliquées : %+v %d", c, p.MinFreeMB)
	}
	if _, ok := p.FindCommand("autre"); ok {
		t.Error("une commande non déclarée ne doit pas exister")
	}
	q, err := Parse([]byte(cmdJSON(t, `,"timeoutSec":30,"maxOutputMB":5`)))
	if err != nil {
		t.Fatal(err)
	}
	if c := q.Commands[0]; c.TimeoutSec != 30 || c.MaxOutputMB != 5 || c.Output != "none" {
		t.Errorf("valeurs explicites perdues : %+v", c)
	}
}

func TestParseCommandsInvalid(t *testing.T) {
	cases := map[string]string{
		"id invalide":      `{"commands":[{"id":"A B","label":"x","argv":["/bin/x"]}]}`,
		"libellé vide":     `{"commands":[{"id":"a","label":" ","argv":["/bin/x"]}]}`,
		"libellé long":     `{"commands":[{"id":"a","label":"` + strings.Repeat("x", 101) + `","argv":["/bin/x"]}]}`,
		"argv vide":        `{"commands":[{"id":"a","label":"x","argv":[]}]}`,
		"argv relatif":     `{"commands":[{"id":"a","label":"x","argv":["pg_dump"]}]}`,
		"argv nul":         `{"commands":[{"id":"a","label":"x","argv":["/bin/x","a\u0000b"]}]}`,
		"argv trop long":   `{"commands":[{"id":"a","label":"x","argv":["/bin/x","` + strings.Repeat("a", 4097) + `"]}]}`,
		"env invalide":     `{"commands":[{"id":"a","label":"x","argv":["/bin/x"],"env":{"1BAD":"v"}}]}`,
		"env valeur nulle": `{"commands":[{"id":"a","label":"x","argv":["/bin/x"],"env":{"A":"v\u0000"}}]}`,
		"envFile relatif":  `{"commands":[{"id":"a","label":"x","argv":["/bin/x"],"envFile":"env"}]}`,
		"timeout trop":     `{"commands":[{"id":"a","label":"x","argv":["/bin/x"],"timeoutSec":99999}]}`,
		"timeout négatif":  `{"commands":[{"id":"a","label":"x","argv":["/bin/x"],"timeoutSec":-1}]}`,
		"output inconnu":   `{"commands":[{"id":"a","label":"x","argv":["/bin/x"],"output":"fichier"}]}`,
		"maxOutput neg":    `{"commands":[{"id":"a","label":"x","argv":["/bin/x"],"maxOutputMB":-1}]}`,
		"minFree négatif":  `{"minFreeMB":-1,"commands":[{"id":"a","label":"x","argv":["/bin/x"]}]}`,
		"champ inconnu":    `{"commands":[{"id":"a","label":"x","argv":["/bin/x"],"shell":true}]}`,
	}
	if runtimeIsWindows() {
		delete(cases, "argv relatif") // chemins absolus POSIX non absolus sous Windows : cas couvert ailleurs
	}
	for name, raw := range cases {
		raw := raw
		if strings.Contains(raw, `"/bin/x"`) && runtimeIsWindows() {
			raw = strings.ReplaceAll(raw, `"/bin/x"`, `"C:/bin/x"`)
		}
		if _, err := Parse([]byte(raw)); err == nil {
			t.Errorf("%s : politique acceptée à tort", name)
		}
	}
}

func TestCommandIDSharesNamespaceWithResources(t *testing.T) {
	dir := abs(t)
	exe := filepath.ToSlash(filepath.Join(dir, "x"))
	raw := `{"resources":[{"id":"dump","kind":"files","label":"L","root":"` + dir + `"}],"commands":[{"id":"dump","label":"x","argv":["` + exe + `"]}]}`
	if _, err := Parse([]byte(raw)); err == nil {
		t.Fatal("un identifiant ne doit pas servir à la fois de ressource et de commande")
	}
	two := `{"commands":[{"id":"a","label":"x","argv":["` + exe + `"]},{"id":"a","label":"y","argv":["` + exe + `"]}]}`
	if _, err := Parse([]byte(two)); err == nil {
		t.Fatal("deux commandes de même identifiant doivent être refusées")
	}
}

func TestArchivesKind(t *testing.T) {
	dir := abs(t)
	p, err := Parse([]byte(`{"resources":[{"id":"nas","kind":"archives","label":"NAS","root":"` + dir + `"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if r, _ := p.Find("nas"); r.Kind != KindArchives {
		t.Fatalf("type inattendu : %+v", r)
	}
}

func runtimeIsWindows() bool { return runtime.GOOS == "windows" }
