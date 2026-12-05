package ops

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/valcriss/le-relais/apps/agent/internal/guard"
	"github.com/valcriss/le-relais/apps/agent/internal/policy"
	"github.com/valcriss/le-relais/apps/agent/internal/safefs"
)

const run1 = "0123abcd-4567"

func code(t *testing.T, err error, want string) {
	t.Helper()
	if err == nil {
		t.Fatalf("erreur « %s » attendue", want)
	}
	if got := guard.CodeOf(err); got != want {
		t.Fatalf("code %q, attendu %q (%v)", got, want, err)
	}
}

func newStage(t *testing.T) Stage { return Stage{Dir: filepath.Join(t.TempDir(), "staging")} }

func sum(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }

// --- Stage -----------------------------------------------------------------------------------------------

func TestStage(t *testing.T) {
	s := newStage(t)
	for _, bad := range []string{"", "../x", "ABC", "a/b", "0123abcd/../.."} {
		if _, err := s.RunDir(bad); guard.CodeOf(err) != guard.CodeBadJob {
			t.Errorf("identifiant %q accepté", bad)
		}
		code(t, s.Clean(bad), guard.CodeBadJob)
	}
	if _, err := s.File(run1, "../evil"); guard.CodeOf(err) != guard.CodeBadJob {
		t.Error("nom de fichier non plat accepté")
	}
	if _, err := s.File("bad id", "ok.txt"); guard.CodeOf(err) != guard.CodeBadJob {
		t.Error("identifiant invalide accepté")
	}
	p, err := s.File(run1, "a.txt")
	if err != nil || filepath.Dir(p) != filepath.Join(s.Dir, run1) {
		t.Fatalf("fichier hors du répertoire d'exécution : %s %v", p, err)
	}
	if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := s.Clean(run1); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(s.Dir, run1)); !os.IsNotExist(err) {
		t.Error("répertoire d'exécution non supprimé")
	}
	if err := s.Clean(run1); err != nil {
		t.Errorf("nettoyage idempotent attendu : %v", err)
	}
}

func TestStageRunDirUnwritable(t *testing.T) {
	f := filepath.Join(t.TempDir(), "fichier")
	if err := os.WriteFile(f, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := Stage{Dir: f}.RunDir(run1) // le « répertoire » parent est un fichier
	code(t, err, guard.CodeInternal)
}

func TestCheckFree(t *testing.T) {
	d := t.TempDir()
	if err := CheckFree(d, 0, 0); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "linux" || runtime.GOOS == "windows" {
		code(t, CheckFree(d, 1<<40, 0), guard.CodeDiskFull)
		code(t, CheckFree(d, 0, 1<<62), guard.CodeDiskFull)
	}
	// Volume absent : jamais recréé, espace inconnu = on poursuit.
	missing := filepath.Join(d, "absent")
	if err := CheckFree(missing, 0, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(missing); !os.IsNotExist(err) {
		t.Fatal("CheckFree ne doit rien créer")
	}
}

// --- Chiffrement -----------------------------------------------------------------------------------------

func key32() []byte { return bytes.Repeat([]byte{7}, KeySize) }

func TestCryptRoundTrip(t *testing.T) {
	for _, n := range []int{0, 1, encChunk - 1, encChunk, encChunk + 1, 3*encChunk + 5} {
		plain := bytes.Repeat([]byte{0xAB}, n)
		var enc, dec bytes.Buffer
		if err := Encrypt(&enc, bytes.NewReader(plain), key32()); err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(enc.Bytes(), []byte{0xAB, 0xAB, 0xAB, 0xAB}) && n > 8 {
			t.Errorf("n=%d : données en clair dans le chiffré", n)
		}
		if err := Decrypt(&dec, bytes.NewReader(enc.Bytes()), key32()); err != nil {
			t.Fatalf("n=%d : %v", n, err)
		}
		if !bytes.Equal(dec.Bytes(), plain) {
			t.Errorf("n=%d : aller-retour différent", n)
		}
	}
}

func encrypted(t *testing.T, n int) []byte {
	t.Helper()
	var enc bytes.Buffer
	if err := Encrypt(&enc, bytes.NewReader(bytes.Repeat([]byte("z"), n)), key32()); err != nil {
		t.Fatal(err)
	}
	return enc.Bytes()
}

func TestCryptRejects(t *testing.T) {
	good := encrypted(t, 3*encChunk)
	wrong := bytes.Repeat([]byte{9}, KeySize)
	flip := append([]byte(nil), good...)
	flip[len(flip)-1] ^= 1
	cases := map[string][]byte{
		"mauvaise clé":    good,
		"octet altéré":    flip,
		"vide":            nil,
		"magic inconnu":   append([]byte("AUTRE-FORMAT"), good[len(encMagic):]...),
		"taille de bloc":  append(append(append([]byte(nil), good[:len(encMagic)]...), 0, 0, 0, 1), good[len(encMagic)+4:]...),
		"tronqué (bloc)":  good[:len(good)-5],
		"tronqué (final)": good[:encHeaderLen+4+encChunk+gcmTagSize],
		"données en trop": append(append([]byte(nil), good...), 1, 2, 3),
		"longueur nulle":  append(append([]byte(nil), good[:encHeaderLen]...), 0, 0, 0, 0),
		"longueur énorme": append(append([]byte(nil), good[:encHeaderLen]...), 0xFF, 0xFF, 0xFF, 0xFF),
		"sans longueur":   good[:encHeaderLen+2],
	}
	for name, data := range cases {
		key := key32()
		if name == "mauvaise clé" {
			key = wrong
		}
		var out bytes.Buffer
		if err := Decrypt(&out, bytes.NewReader(data), key); !errors.Is(err, ErrDecrypt) {
			t.Errorf("%s : ErrDecrypt attendu, obtenu %v", name, err)
		}
	}
	// Blocs permutés : le compteur dans le nonce l'interdit.
	body := good[encHeaderLen:]
	sz := 4 + encChunk + gcmTagSize
	swapped := append([]byte(nil), good[:encHeaderLen]...)
	swapped = append(swapped, body[sz:2*sz]...)
	swapped = append(swapped, body[:sz]...)
	swapped = append(swapped, body[2*sz:]...)
	if err := Decrypt(io.Discard, bytes.NewReader(swapped), key32()); !errors.Is(err, ErrDecrypt) {
		t.Errorf("blocs permutés acceptés : %v", err)
	}
}

func TestCryptKeyAndIO(t *testing.T) {
	if err := Encrypt(io.Discard, bytes.NewReader(nil), []byte("court")); err == nil {
		t.Error("clé courte acceptée (chiffrement)")
	}
	if err := Decrypt(io.Discard, bytes.NewReader(nil), nil); err == nil {
		t.Error("clé absente acceptée (déchiffrement)")
	}
	if err := Encrypt(failWriter{}, bytes.NewReader([]byte("x")), key32()); err == nil {
		t.Error("erreur d'écriture ignorée (en-tête)")
	}
	if err := Encrypt(&failAfter{n: encHeaderLen}, bytes.NewReader([]byte("x")), key32()); err == nil {
		t.Error("erreur d'écriture ignorée (longueur)")
	}
	if err := Encrypt(&failAfter{n: encHeaderLen + 4}, bytes.NewReader([]byte("x")), key32()); err == nil {
		t.Error("erreur d'écriture ignorée (bloc)")
	}
	if err := Encrypt(io.Discard, failReader{}, key32()); err == nil {
		t.Error("erreur de lecture ignorée (premier bloc)")
	}
	if err := Encrypt(io.Discard, &readThenFail{data: bytes.Repeat([]byte("a"), encChunk)}, key32()); err == nil {
		t.Error("erreur de lecture ignorée (bloc suivant)")
	}
	good := encrypted(t, 10)
	if err := Decrypt(failWriter{}, bytes.NewReader(good), key32()); err == nil {
		t.Error("erreur d'écriture ignorée au déchiffrement")
	}
}

type failWriter struct{}

func (failWriter) Write([]byte) (int, error) { return 0, errors.New("disque plein") }

type failAfter struct{ n int }

func (f *failAfter) Write(p []byte) (int, error) {
	if f.n <= 0 {
		return 0, errors.New("disque plein")
	}
	f.n -= len(p)
	return len(p), nil
}

type failReader struct{}

func (failReader) Read([]byte) (int, error) { return 0, errors.New("lecture impossible") }

type readThenFail struct {
	data []byte
	done bool
}

func (r *readThenFail) Read(p []byte) (int, error) {
	if !r.done {
		r.done = true
		return copy(p, r.data), nil
	}
	return 0, errors.New("lecture impossible")
}

// --- Commandes -------------------------------------------------------------------------------------------

func helperCmd(mode string, mod func(*policy.Command)) policy.Command {
	c := policy.Command{
		ID: "dump", Label: "Dump", Argv: []string{os.Args[0], "-test.run=^TestHelperProcess$"},
		Env:        map[string]string{"RELAIS_HELPER": "1", "HELPER_MODE": mode, "FIXED": "fixe"},
		TimeoutSec: 20, Output: "stdout", MaxOutputMB: 64,
	}
	if mod != nil {
		mod(&c)
	}
	return c
}

func TestRunCommandStdout(t *testing.T) {
	s := newStage(t)
	res, err := RunCommand(context.Background(), helperCmd("dump", nil), s, run1, "dump.sql", 0)
	if err != nil || res.ExitCode != 0 {
		t.Fatalf("%v %+v", err, res)
	}
	data, err := os.ReadFile(filepath.Join(s.Dir, run1, "dump.sql"))
	if err != nil || !strings.Contains(string(data), "CREATE TABLE") {
		t.Fatalf("sortie non conservée : %q %v", data, err)
	}
	if res.Bytes != int64(len(data)) || res.SHA256 != sum(data) {
		t.Errorf("empreinte ou taille fausse : %+v", res)
	}
	// Sans sortie conservée : rien n'est écrit.
	res, err = RunCommand(context.Background(), helperCmd("dump", func(c *policy.Command) { c.Output = "none" }), s, run1, "", 0)
	if err != nil || res.Bytes == 0 {
		t.Fatalf("%v %+v", err, res)
	}
	// Le fichier existe déjà : jamais écrasé.
	_, err = RunCommand(context.Background(), helperCmd("dump", nil), s, run1, "dump.sql", 0)
	code(t, err, guard.CodeExists)
}

func TestRunCommandEnvironment(t *testing.T) {
	t.Setenv("RELAIS_SECRET_AGENT", "jeton-de-l-agent")
	dir := t.TempDir()
	envFile := filepath.Join(dir, "db.env")
	if err := os.WriteFile(envFile, []byte("# commentaire\n\nSECRET_TOKEN=\"s3cr3t-valeur\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := newStage(t)
	_, err := RunCommand(context.Background(), helperCmd("env", func(c *policy.Command) { c.EnvFile = envFile }), s, run1, "env.out", 0)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(filepath.Join(s.Dir, run1, "env.out"))
	if string(got) != "s3cr3t-valeur|fixe|" {
		t.Fatalf("environnement inattendu : %q (le secret de l'agent ne doit jamais être hérité)", got)
	}
	bad := filepath.Join(dir, "mauvais.env")
	if err := os.WriteFile(bad, []byte("pas-un-couple\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = RunCommand(context.Background(), helperCmd("env", func(c *policy.Command) { c.EnvFile = bad }), s, "aaaabbbb-1", "e.out", 0)
	code(t, err, guard.CodeUnavailable)
	_, err = RunCommand(context.Background(), helperCmd("env", func(c *policy.Command) { c.EnvFile = filepath.Join(dir, "absent") }), s, "aaaabbbb-2", "e.out", 0)
	code(t, err, guard.CodeUnavailable)
}

func TestRunCommandFailureRedactsSecrets(t *testing.T) {
	s := newStage(t)
	c := helperCmd("fail", func(c *policy.Command) { c.Env["DB_PASSWORD"] = "hunter2secret" })
	res, err := RunCommand(context.Background(), c, s, run1, "dump.sql", 0)
	if err != nil {
		t.Fatal(err)
	}
	if res.ExitCode != 3 {
		t.Errorf("code de sortie %d", res.ExitCode)
	}
	if strings.Contains(res.StderrTail, "hunter2secret") || !strings.Contains(res.StderrTail, "***") {
		t.Errorf("secret non expurgé : %q", res.StderrTail)
	}
	if _, err := os.Stat(filepath.Join(s.Dir, run1, "dump.sql")); !os.IsNotExist(err) {
		t.Error("une sortie d'une commande en échec ne doit pas être conservée")
	}
}

func TestRunCommandLimits(t *testing.T) {
	s := newStage(t)
	_, err := RunCommand(context.Background(), helperCmd("sleep", func(c *policy.Command) { c.TimeoutSec = 1 }), s, run1, "a.out", 0)
	code(t, err, guard.CodeTimeout)
	_, err = RunCommand(context.Background(), helperCmd("flood", func(c *policy.Command) { c.MaxOutputMB = 1 }), s, "aaaabbbb-3", "b.out", 0)
	code(t, err, guard.CodeTooLarge)
	if _, err := os.Stat(filepath.Join(s.Dir, "aaaabbbb-3", "b.out")); !os.IsNotExist(err) {
		t.Error("sortie partielle conservée")
	}
	_, err = RunCommand(context.Background(), helperCmd("dump", func(c *policy.Command) { c.Argv = []string{filepath.Join(t.TempDir(), "absent")} }), s, "aaaabbbb-4", "c.out", 0)
	code(t, err, guard.CodeUnavailable)
}

func TestRunCommandRejects(t *testing.T) {
	s := newStage(t)
	_, err := RunCommand(context.Background(), helperCmd("dump", nil), s, "../x", "a.out", 0)
	code(t, err, guard.CodeBadJob)
	_, err = RunCommand(context.Background(), helperCmd("dump", nil), s, run1, "../a.out", 0)
	code(t, err, guard.CodeBadJob)
	if runtime.GOOS == "linux" || runtime.GOOS == "windows" {
		_, err = RunCommand(context.Background(), helperCmd("dump", nil), s, run1, "a.out", 1<<40)
		code(t, err, guard.CodeDiskFull)
	}
}

func TestRedactAndTail(t *testing.T) {
	if got := redact("a hunter2 b\xff", []string{"hunter2"}); got != "a *** b?" {
		t.Errorf("redact : %q", got)
	}
	tl := &tail{}
	_, _ = tl.Write(bytes.Repeat([]byte("a"), stderrKeep+10))
	if len(tl.b) != stderrKeep {
		t.Errorf("taille conservée : %d", len(tl.b))
	}
}

// --- Empaquetage -----------------------------------------------------------------------------------------

func tree(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	files := map[string]string{
		"a.txt": "alpha", "sub/b.txt": "bravo", "sub/deep/c.txt": "charlie",
		"secret.key": "NE-PAS-INCLURE", "cache/tmp.bin": "tmp", "vide.txt": "",
	}
	for name, body := range files {
		p := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func readTarGz(t *testing.T, p string) map[string]string {
	t.Helper()
	f, err := os.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return out
		}
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(tr)
		out[h.Name] = string(b)
	}
}

func TestPackFiles(t *testing.T) {
	root, err := safefs.Open(tree(t))
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	s := newStage(t)
	res, err := PackFiles(root, ".", []string{"*.key", "cache"}, s, run1, "files.tar.gz", 0)
	if err != nil {
		t.Fatal(err)
	}
	got := readTarGz(t, filepath.Join(s.Dir, run1, "files.tar.gz"))
	if got["a.txt"] != "alpha" || got["sub/deep/c.txt"] != "charlie" || got["sub/"] != "" {
		t.Errorf("contenu inattendu : %v", got)
	}
	if _, ok := got["secret.key"]; ok {
		t.Error("exclusion par nom ignorée")
	}
	for name := range got {
		if strings.HasPrefix(name, "cache") {
			t.Errorf("exclusion de répertoire ignorée : %s", name)
		}
	}
	if res.Files != 4 || res.Bytes == 0 || len(res.SHA256) != 64 {
		t.Errorf("résultat : %+v", res)
	}
	_, err = PackFiles(root, ".", nil, s, run1, "files.tar.gz", 0)
	code(t, err, guard.CodeExists)
	sub, err := PackFiles(root, "sub", nil, s, run1, "sub.tar.gz", 0)
	if err != nil || sub.Files != 2 {
		t.Fatalf("%v %+v", err, sub)
	}
	_, err = PackFiles(root, "absent", nil, s, run1, "x.tar.gz", 0)
	code(t, err, guard.CodeNotFound)
	if _, err := os.Stat(filepath.Join(s.Dir, run1, "x.tar.gz")); !os.IsNotExist(err) {
		t.Error("archive partielle conservée après échec")
	}
}

func TestPackFilesRejects(t *testing.T) {
	root, _ := safefs.Open(tree(t))
	defer root.Close()
	s := newStage(t)
	for _, bad := range [][]string{{""}, {"../x"}, {"/abs"}, {"a\\b"}, {"["}, {strings.Repeat("x", 201)}, make([]string, 51)} {
		_, err := PackFiles(root, ".", bad, s, run1, "r.tar.gz", 0)
		code(t, err, guard.CodeBadJob)
	}
	_, err := PackFiles(root, ".", nil, s, "mauvais id", "r.tar.gz", 0)
	code(t, err, guard.CodeBadJob)
	_, err = PackFiles(root, ".", nil, s, run1, "../r.tar.gz", 0)
	code(t, err, guard.CodeBadJob)
	if runtime.GOOS == "linux" || runtime.GOOS == "windows" {
		_, err = PackFiles(root, ".", nil, s, run1, "r.tar.gz", 1<<40)
		code(t, err, guard.CodeDiskFull)
	}
}

func TestPackFilesTruncatedListingFails(t *testing.T) {
	old := safefs.MaxEntries
	safefs.MaxEntries = 2
	defer func() { safefs.MaxEntries = old }()
	root, _ := safefs.Open(tree(t))
	defer root.Close()
	s := newStage(t)
	_, err := PackFiles(root, ".", nil, s, run1, "t.tar.gz", 0)
	code(t, err, guard.CodeTooLarge) // une archive incomplète ne doit jamais passer pour complète
}

func TestPackFilesSkipsLinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("liens symboliques non créables sans privilège sous Windows")
	}
	dir := tree(t)
	outside := filepath.Join(t.TempDir(), "hors-racine.txt")
	if err := os.WriteFile(outside, []byte("SECRET"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "lien.txt")); err != nil {
		t.Fatal(err)
	}
	root, _ := safefs.Open(dir)
	defer root.Close()
	s := newStage(t)
	if _, err := PackFiles(root, ".", nil, s, run1, "l.tar.gz", 0); err != nil {
		t.Fatal(err)
	}
	for name, body := range readTarGz(t, filepath.Join(s.Dir, run1, "l.tar.gz")) {
		if name == "lien.txt" || strings.Contains(body, "SECRET") {
			t.Fatalf("lien symbolique suivi : %s", name)
		}
	}
}

// --- Archive finale --------------------------------------------------------------------------------------

func stageFile(t *testing.T, s Stage, name, body string) {
	t.Helper()
	p, err := s.File(run1, name)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestBuildArchive(t *testing.T) {
	s := newStage(t)
	stageFile(t, s, "step1.out", "CREATE TABLE t;")
	stageFile(t, s, "step2.tar.gz", "FAUX-TAR")
	manifest := []byte(`{"recipe":"Serveur","version":3}`)
	entries := []Entry{{Name: "database/backup.sql", Stage: "step1.out"}, {Name: "volumes/data.tar.gz", Stage: "step2.tar.gz"}}
	res, err := BuildArchive(s, run1, "archive.tar.gz", entries, manifest, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	if res.Name != "archive.tar.gz" || res.Files != 2 {
		t.Fatalf("%+v", res)
	}
	got := readTarGz(t, filepath.Join(s.Dir, run1, "archive.tar.gz"))
	if got["database/backup.sql"] != "CREATE TABLE t;" || got["manifest.json"] != string(manifest) {
		t.Fatalf("contenu : %v", got)
	}
	if !strings.Contains(got["README.md"], "relais-agent decrypt") {
		t.Error("README incomplet")
	}
	for _, line := range strings.Split(strings.TrimSpace(got["checksums.sha256"]), "\n") {
		parts := strings.SplitN(line, "  ", 2)
		body, ok := got[parts[1]]
		if !ok || sum([]byte(body)) != parts[0] {
			t.Errorf("empreinte fausse : %s", line)
		}
	}
	data, _ := os.ReadFile(filepath.Join(s.Dir, run1, "archive.tar.gz"))
	if res.SHA256 != sum(data) || res.Bytes != int64(len(data)) {
		t.Error("empreinte de l'archive fausse")
	}
}

func TestBuildArchiveEncrypted(t *testing.T) {
	s := newStage(t)
	stageFile(t, s, "d.out", "SECRET-DUMP")
	res, err := BuildArchive(s, run1, "a.tar.gz", []Entry{{Name: "database/d.sql", Stage: "d.out"}}, []byte(`{}`), key32(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if res.Name != "a.tar.gz.enc" {
		t.Fatalf("nom : %s", res.Name)
	}
	if _, err := os.Stat(filepath.Join(s.Dir, run1, "a.tar.gz")); !os.IsNotExist(err) {
		t.Error("la version en clair doit être supprimée")
	}
	enc, _ := os.ReadFile(filepath.Join(s.Dir, run1, "a.tar.gz.enc"))
	if bytes.Contains(enc, []byte("SECRET-DUMP")) || res.SHA256 != sum(enc) {
		t.Error("archive chiffrée incorrecte")
	}
	var plain bytes.Buffer
	if err := Decrypt(&plain, bytes.NewReader(enc), key32()); err != nil {
		t.Fatal(err)
	}
	gz, err := gzip.NewReader(&plain)
	if err != nil {
		t.Fatal(err)
	}
	tr := tar.NewReader(gz)
	found := false
	for {
		h, err := tr.Next()
		if err != nil {
			break
		}
		b, _ := io.ReadAll(tr)
		if h.Name == "database/d.sql" && string(b) == "SECRET-DUMP" {
			found = true
		}
	}
	if !found {
		t.Error("contenu introuvable après déchiffrement")
	}
}

func TestBuildArchiveRejects(t *testing.T) {
	s := newStage(t)
	stageFile(t, s, "a.out", "A")
	ok := []Entry{{Name: "x/a.txt", Stage: "a.out"}}
	cases := map[string]struct {
		name     string
		entries  []Entry
		manifest string
		key      []byte
		want     string
	}{
		"nom d'archive":     {"../a.tar.gz", ok, `{}`, nil, guard.CodeBadJob},
		"clé courte":        {"a.tar.gz", ok, `{}`, []byte("court"), guard.CodeBadJob},
		"manifest":          {"a.tar.gz", ok, `pas du json`, nil, guard.CodeBadJob},
		"manifest énorme":   {"a.tar.gz", ok, `"` + strings.Repeat("x", 300*1024) + `"`, nil, guard.CodeBadJob},
		"chemin absolu":     {"a.tar.gz", []Entry{{Name: "/etc/passwd", Stage: "a.out"}}, `{}`, nil, guard.CodeBadJob},
		"remontée":          {"a.tar.gz", []Entry{{Name: "../x", Stage: "a.out"}}, `{}`, nil, guard.CodeBadJob},
		"racine":            {"a.tar.gz", []Entry{{Name: ".", Stage: "a.out"}}, `{}`, nil, guard.CodeBadJob},
		"nom réservé":       {"a.tar.gz", []Entry{{Name: "checksums.sha256", Stage: "a.out"}}, `{}`, nil, guard.CodeBadJob},
		"doublon":           {"a.tar.gz", []Entry{{Name: "x", Stage: "a.out"}, {Name: "x", Stage: "a.out"}}, `{}`, nil, guard.CodeBadJob},
		"artefact absent":   {"a.tar.gz", []Entry{{Name: "x", Stage: "absent.out"}}, `{}`, nil, guard.CodeNotFound},
		"artefact non plat": {"a.tar.gz", []Entry{{Name: "x", Stage: "../a.out"}}, `{}`, nil, guard.CodeBadJob},
	}
	for name, c := range cases {
		_, err := BuildArchive(s, run1, c.name, c.entries, []byte(c.manifest), c.key, 0)
		if guard.CodeOf(err) != c.want || err == nil {
			t.Errorf("%s : code %q attendu %q (%v)", name, guard.CodeOf(err), c.want, err)
		}
	}
	_, err := BuildArchive(s, "mauvais id", "a.tar.gz", ok, []byte(`{}`), nil, 0)
	code(t, err, guard.CodeBadJob)
	if runtime.GOOS == "linux" || runtime.GOOS == "windows" {
		_, err = BuildArchive(s, run1, "b.tar.gz", ok, []byte(`{}`), nil, 1<<40)
		code(t, err, guard.CodeDiskFull)
	}
	if _, err := BuildArchive(s, run1, "c.tar.gz", ok, []byte(`{}`), nil, 0); err != nil {
		t.Fatal(err)
	}
	_, err = BuildArchive(s, run1, "c.tar.gz", ok, []byte(`{}`), nil, 0)
	code(t, err, guard.CodeExists)
	_, err = BuildArchive(s, run1, "d.tar.gz", ok, []byte(`{}`), key32(), 0)
	if err != nil {
		t.Fatal(err)
	}
	stageFile(t, s, "e.tar.gz.enc", "occupé")
	_, err = BuildArchive(s, run1, "e.tar.gz", ok, []byte(`{}`), key32(), 0)
	code(t, err, guard.CodeExists)
}

// --- Destinations ----------------------------------------------------------------------------------------

func TestDestination(t *testing.T) {
	dest := t.TempDir()
	src := filepath.Join(t.TempDir(), "a.tar.gz")
	body := bytes.Repeat([]byte("données"), 1000)
	if err := os.WriteFile(src, body, 0o600); err != nil {
		t.Fatal(err)
	}
	want := sum(body)
	res, err := Put(dest, src, "sauvegarde-1.tar.gz", want, 0)
	if err != nil || res.SHA256 != want || res.Bytes != int64(len(body)) {
		t.Fatalf("%v %+v", err, res)
	}
	if entries, _ := os.ReadDir(dest); len(entries) != 1 {
		t.Errorf("fichier temporaire laissé : %v", entries)
	}
	_, err = Put(dest, src, "sauvegarde-1.tar.gz", want, 0)
	code(t, err, guard.CodeExists) // jamais d'écrasement
	v, err := Verify(dest, "sauvegarde-1.tar.gz", want)
	if err != nil || !v.Present || !v.Match || v.Bytes != int64(len(body)) {
		t.Fatalf("%v %+v", err, v)
	}
	v, _ = Verify(dest, "sauvegarde-1.tar.gz", sum([]byte("autre")))
	if !v.Present || v.Match {
		t.Errorf("empreinte différente non détectée : %+v", v)
	}
	if err := os.WriteFile(filepath.Join(dest, "sauvegarde-1.tar.gz"), []byte("corrompu"), 0o600); err != nil {
		t.Fatal(err)
	}
	if v, _ = Verify(dest, "sauvegarde-1.tar.gz", want); v.Match {
		t.Error("corruption non détectée")
	}
	if v, err = Verify(dest, "absente.tar.gz", want); err != nil || v.Present {
		t.Errorf("archive absente : %v %+v", err, v)
	}
	if err := Remove(dest, "sauvegarde-1.tar.gz"); err != nil {
		t.Fatal(err)
	}
	if err := Remove(dest, "sauvegarde-1.tar.gz"); err != nil {
		t.Errorf("suppression idempotente attendue : %v", err)
	}
}

func TestDestinationRejects(t *testing.T) {
	dest := t.TempDir()
	src := filepath.Join(t.TempDir(), "a.tar.gz")
	_ = os.WriteFile(src, []byte("x"), 0o600)
	for _, bad := range []string{"", "../a.tar.gz", "a.zip", "a/b.tar.gz", ".cache.tar.gz", "a.tar.gz.part", "a\\b.tar.gz"} {
		_, err := Put(dest, src, bad, "", 0)
		code(t, err, guard.CodeBadJob)
		_, err = Verify(dest, bad, "")
		code(t, err, guard.CodeBadJob)
		code(t, Remove(dest, bad), guard.CodeBadJob)
	}
	_, err := Put(dest, filepath.Join(dest, "absent"), "a.tar.gz", "", 0)
	code(t, err, guard.CodeNotFound)
	_, err = Put(dest, t.TempDir(), "a.tar.gz", "", 0) // un répertoire n'est pas une source valide
	if err == nil {
		t.Error("répertoire accepté comme source")
	}
	_, err = Put(dest, src, "a.tar.gz", sum([]byte("autre")), 0)
	code(t, err, guard.CodeIntegrity)
	if entries, _ := os.ReadDir(dest); len(entries) != 0 {
		t.Errorf("résidu après échec d'intégrité : %v", entries)
	}
	// Destination absente (volume démonté) : refus, jamais recréée.
	missing := filepath.Join(dest, "absente")
	_, err = Put(missing, src, "a.tar.gz", "", 0)
	code(t, err, guard.CodeUnavailable)
	if _, err := os.Stat(missing); !os.IsNotExist(err) {
		t.Error("destination recréée")
	}
	_, err = Verify(missing, "a.tar.gz", "")
	code(t, err, guard.CodeUnavailable)
	code(t, Remove(missing, "a.tar.gz"), guard.CodeUnavailable)
	if runtime.GOOS == "linux" || runtime.GOOS == "windows" {
		_, err = Put(dest, src, "a.tar.gz", "", 1<<40)
		code(t, err, guard.CodeDiskFull)
	}
}
