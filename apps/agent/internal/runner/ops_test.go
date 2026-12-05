package runner

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/valcriss/le-relais/apps/agent/internal/console"
	"github.com/valcriss/le-relais/apps/agent/internal/ops"
	"github.com/valcriss/le-relais/apps/agent/internal/policy"
)

// TestHelperProcess est le « programme » local déclaré dans la politique des tests (ré-exécution du binaire de test).
func TestHelperProcess(t *testing.T) {
	if os.Getenv("RELAIS_HELPER") != "1" {
		return
	}
	fmt.Print("CREATE TABLE t;\n")
	os.Exit(0)
}

const run1 = "aaaabbbb-0001"

func opsSetup(t *testing.T) (*Runner, *fakeLink, string, string) {
	t.Helper()
	files := t.TempDir()
	_ = os.WriteFile(filepath.Join(files, "a.txt"), []byte("alpha"), 0o600)
	_ = os.Mkdir(filepath.Join(files, "sub"), 0o755)
	_ = os.WriteFile(filepath.Join(files, "sub", "b.txt"), []byte("beta"), 0o600)
	dest := t.TempDir()
	pol, err := policy.Parse([]byte(`{"resources":[` +
		`{"id":"docs","kind":"files","label":"Docs","root":` + quote(files) + `},` +
		`{"id":"coffre","kind":"archives","label":"Coffre","root":` + quote(dest) + `}],` +
		`"commands":[{"id":"dump","label":"Dump","argv":[` + quote(os.Args[0]) + `,"-test.run=^TestHelperProcess$"],` +
		`"env":{"RELAIS_HELPER":"1"},"timeoutSec":20,"output":"stdout","disruptive":true}]}`))
	if err != nil {
		t.Fatal(err)
	}
	r, l, _ := setup(t)
	r.Policy = pol
	r.Stage = ops.Stage{Dir: filepath.Join(t.TempDir(), "staging")}
	return r, l, files, dest
}

func opJob(kind, res string, args any) console.Job {
	j := job(kind, res, "", "")
	if args != nil {
		j.Args, _ = json.Marshal(args)
	}
	return j
}

func TestOpsFullBackupFlow(t *testing.T) {
	r, l, _, dest := opsSetup(t)

	res := exec(t, r, l, opJob("cmd.run", "dump", map[string]any{"run": run1, "out": "dump.sql"}))
	if res.status != "ok" || res.meta["bytes"] != float64(16) {
		t.Fatalf("commande : %+v", res)
	}
	j := opJob("fs.pack", "docs", map[string]any{"run": run1, "out": "files.tar.gz", "exclude": []string{"b.txt"}})
	j.Path = ""
	res = exec(t, r, l, j)
	if res.status != "ok" || res.meta["files"] != float64(1) {
		t.Fatalf("empaquetage : %+v", res)
	}
	key := base64.StdEncoding.EncodeToString(make([]byte, 32))
	res = exec(t, r, l, opJob("pack.build", "", map[string]any{
		"run": run1, "name": "sauvegarde.tar.gz", "key": key, "manifest": map[string]any{"v": 1},
		"entries": []ops.Entry{{Name: "db/dump.sql", Stage: "dump.sql"}, {Name: "files/files.tar.gz", Stage: "files.tar.gz"}},
	}))
	if res.status != "ok" || res.meta["name"] != "sauvegarde.tar.gz.enc" {
		t.Fatalf("assemblage : %+v", res)
	}
	sum, _ := res.meta["sha256"].(string)
	res = exec(t, r, l, opJob("dest.put", "coffre", map[string]any{"run": run1, "stage": "sauvegarde.tar.gz.enc", "name": "sauvegarde.tar.gz.enc", "sha256": sum}))
	if res.status != "ok" {
		t.Fatalf("dépôt : %+v", res)
	}
	res = exec(t, r, l, opJob("dest.put", "coffre", map[string]any{"run": run1, "stage": "sauvegarde.tar.gz.enc", "name": "sauvegarde.tar.gz.enc"}))
	if res.status == "ok" {
		t.Fatalf("écrasement accepté : %+v", res)
	}
	res = exec(t, r, l, opJob("dest.verify", "coffre", map[string]any{"name": "sauvegarde.tar.gz.enc", "sha256": sum}))
	if res.status != "ok" || res.meta["match"] != true {
		t.Fatalf("vérification : %+v", res)
	}
	// Téléchargement d'une archive du dépôt (lecture seule) ; pas de miniature sur un dépôt.
	res = exec(t, r, l, job("fs.read", "coffre", "sauvegarde.tar.gz.enc", ""))
	got := sha256.Sum256(res.body)
	if res.status != "ok" || hex.EncodeToString(got[:]) != sum {
		t.Fatalf("lecture dépôt : %+v", res.meta)
	}
	if res = exec(t, r, l, job("fs.thumb", "coffre", "sauvegarde.tar.gz.enc", "")); res.status == "ok" {
		t.Fatalf("miniature sur un dépôt : %+v", res)
	}
	// Lecture de l'archive depuis le staging (flux vers la console).
	res = exec(t, r, l, opJob("stage.read", "", map[string]any{"run": run1, "name": "sauvegarde.tar.gz.enc"}))
	if res.status != "ok" || hex.EncodeToString(func() []byte { s := sha256.Sum256(res.body); return s[:] }()) != sum {
		t.Fatalf("stage.read : %+v", res.meta)
	}
	res = exec(t, r, l, opJob("dest.delete", "coffre", map[string]any{"name": "sauvegarde.tar.gz.enc"}))
	if res.status != "ok" {
		t.Fatalf("suppression : %+v", res)
	}
	if _, err := os.Stat(filepath.Join(dest, "sauvegarde.tar.gz.enc")); err == nil {
		t.Error("archive toujours présente")
	}
	res = exec(t, r, l, opJob("stage.clean", "", map[string]any{"run": run1}))
	if res.status != "ok" {
		t.Fatalf("nettoyage : %+v", res)
	}
	if _, err := os.Stat(filepath.Join(r.Stage.Dir, run1)); err == nil {
		t.Error("staging non nettoyé")
	}
}

func TestOpsRefusals(t *testing.T) {
	r, l, _, _ := opsSetup(t)
	cases := []struct {
		name string
		j    console.Job
	}{
		{"sans arguments", opJob("cmd.run", "dump", nil)},
		{"champ inconnu", opJob("cmd.run", "dump", map[string]any{"run": run1, "out": "d.sql", "argv": []string{"rm"}})},
		{"commande inconnue", opJob("cmd.run", "autre", map[string]any{"run": run1, "out": "d.sql"})},
		{"run invalide", opJob("cmd.run", "dump", map[string]any{"run": "../x", "out": "d.sql"})},
		{"pack sur dépôt", opJob("fs.pack", "coffre", map[string]any{"run": run1, "out": "f.tar.gz"})},
		{"pack ressource inconnue", opJob("fs.pack", "nulle", map[string]any{"run": run1, "out": "f.tar.gz"})},
		{"clé invalide", opJob("pack.build", "", map[string]any{"run": run1, "name": "a.tar.gz", "key": "!!", "manifest": 1})},
		{"dépôt sur files", opJob("dest.put", "docs", map[string]any{"run": run1, "stage": "x", "name": "a.tar.gz"})},
		{"vérif sur files", opJob("dest.verify", "docs", map[string]any{"name": "a.tar.gz"})},
		{"suppression sur files", opJob("dest.delete", "docs", map[string]any{"name": "a.tar.gz"})},
		{"nom d'archive invalide", opJob("dest.delete", "coffre", map[string]any{"name": "../etc.tar.gz"})},
		{"dépôt source invalide", opJob("dest.put", "coffre", map[string]any{"run": run1, "stage": "../x", "name": "a.tar.gz"})},
		{"stage.read invalide", opJob("stage.read", "", map[string]any{"run": run1, "name": "../x"})},
		{"stage.read absent", opJob("stage.read", "", map[string]any{"run": run1, "name": "absent.bin"})},
		{"stage.clean invalide", opJob("stage.clean", "", map[string]any{"run": "x"})},
	}
	for _, c := range cases {
		if res := exec(t, r, l, c.j); res.status == "ok" {
			t.Errorf("%s : accepté (%+v)", c.name, res)
		}
	}
	// pack : chemin hors ressource refusé.
	j := opJob("fs.pack", "docs", map[string]any{"run": run1, "out": "f.tar.gz"})
	j.Path = "../.."
	if res := exec(t, r, l, j); res.status == "ok" {
		t.Errorf("chemin hors ressource accepté : %+v", res)
	}
	// stage.read d'un répertoire : pas un fichier régulier.
	dir, _ := r.Stage.RunDir(run1)
	_ = os.Mkdir(filepath.Join(dir, "rep"), 0o700)
	if res := exec(t, r, l, opJob("stage.read", "", map[string]any{"run": run1, "name": "rep"})); res.status == "ok" {
		t.Errorf("répertoire lu : %+v", res)
	}
}

func TestOpsRefusedWithoutStage(t *testing.T) {
	r, l, _, _ := opsSetup(t)
	r.Stage = ops.Stage{}
	res := exec(t, r, l, opJob("stage.clean", "", map[string]any{"run": run1}))
	if res.status == "ok" {
		t.Fatalf("opération acceptée sans staging : %+v", res)
	}
}

func TestOpsUnknownKindIsNotAnOp(t *testing.T) {
	r, l, _, _ := opsSetup(t)
	if res := exec(t, r, l, job("fs.exec", "dump", "", "")); res.status == "ok" {
		t.Fatalf("ordre inconnu accepté : %+v", res)
	}
	if !opKinds["cmd.run"] || opKinds["fs.read"] {
		t.Error("table des ordres incohérente")
	}
	if resultTimeoutFor("stage.read") <= resultTimeoutFor("fs.list") {
		t.Error("le délai d'une lecture d'archive doit être plus long")
	}
	// Argument en trop après l'objet JSON.
	j := opJob("stage.clean", "", nil)
	j.Args = json.RawMessage(`{"run":"` + run1 + `"} {}`)
	if res := exec(t, r, l, j); res.status == "ok" {
		t.Fatalf("JSON multiple accepté : %+v", res)
	}
}

func TestResourcesIncludeCommands(t *testing.T) {
	r, _, _, _ := opsSetup(t)
	var found bool
	for _, x := range r.Resources() {
		if x.ID == "dump" {
			found = x.Kind == "command" && x.Disruptive && x.Available && strings.TrimSpace(x.Label) == "Dump"
		}
	}
	if !found {
		t.Fatalf("commande absente de l'inventaire : %+v", r.Resources())
	}
}
