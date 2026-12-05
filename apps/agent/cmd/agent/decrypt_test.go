package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/valcriss/le-relais/apps/agent/internal/ops"
)

func TestDecryptRoundTripAndFailures(t *testing.T) {
	dir := t.TempDir()
	key := bytes.Repeat([]byte{7}, ops.KeySize)
	keyFile := filepath.Join(dir, "cle")
	_ = os.WriteFile(keyFile, []byte(base64.StdEncoding.EncodeToString(key)+"\n"), 0o600)

	var enc bytes.Buffer
	if err := ops.Encrypt(&enc, strings.NewReader("contenu secret"), key); err != nil {
		t.Fatal(err)
	}
	in := filepath.Join(dir, "a.enc")
	_ = os.WriteFile(in, enc.Bytes(), 0o600)
	outPath := filepath.Join(dir, "a.tar.gz")

	run := func(args ...string) (int, string) {
		var o, e bytes.Buffer
		code := execute(context.Background(), append([]string{"decrypt"}, args...), noEnv, &o, &e)
		return code, e.String()
	}
	if code, _ := run("--key-file", keyFile, in, outPath); code != 0 {
		t.Fatalf("déchiffrement : %d", code)
	}
	if b, _ := os.ReadFile(outPath); string(b) != "contenu secret" {
		t.Fatalf("contenu : %q", b)
	}
	// Jamais d'écrasement.
	if code, _ := run("--key-file", keyFile, in, outPath); code != 1 {
		t.Errorf("écrasement accepté : %d", code)
	}
	// Usage, clé absente, clé invalide, entrée absente.
	if code, _ := run(in); code != 2 {
		t.Errorf("usage : %d", code)
	}
	if code, _ := run("--bogus"); code != 2 {
		t.Errorf("option inconnue : %d", code)
	}
	if code, _ := run("--key-file", filepath.Join(dir, "nulle"), in, filepath.Join(dir, "x1")); code != 1 {
		t.Errorf("clé absente : %d", code)
	}
	bad := filepath.Join(dir, "mauvaise")
	_ = os.WriteFile(bad, []byte("pas-base64!"), 0o600)
	if code, _ := run("--key-file", bad, in, filepath.Join(dir, "x2")); code != 1 {
		t.Errorf("clé invalide : %d", code)
	}
	if code, _ := run("--key-file", keyFile, filepath.Join(dir, "nulle"), filepath.Join(dir, "x3")); code != 1 {
		t.Errorf("entrée absente : %d", code)
	}
	// Mauvaise clé : échec et aucune sortie conservée.
	other := filepath.Join(dir, "autre")
	_ = os.WriteFile(other, []byte(base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{9}, ops.KeySize))), 0o600)
	x4 := filepath.Join(dir, "x4")
	if code, msg := run("--key-file", other, in, x4); code != 1 || !strings.Contains(msg, "déchiffrement impossible") {
		t.Errorf("mauvaise clé : %d %q", code, msg)
	}
	if _, err := os.Stat(x4); err == nil {
		t.Error("sortie partielle conservée")
	}
}
