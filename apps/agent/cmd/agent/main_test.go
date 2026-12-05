package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func noEnv(string) string { return "" }

func envOf(m map[string]string) env { return func(k string) string { return m[k] } }

func TestExecuteBasics(t *testing.T) {
	cas := []struct {
		args []string
		code int
		out  string
		err  string
	}{
		{[]string{"version"}, 0, "0.0.0-dev", ""},
		{nil, 2, "", "usage"},
		{[]string{"exec", "ls"}, 2, "", "usage"},
		{[]string{"healthcheck", "-inconnu"}, 2, "", "flag"},
		{[]string{"enroll", "-inconnu"}, 2, "", "flag"},
		{[]string{"run", "-inconnu"}, 2, "", "flag"},
		{[]string{"enroll"}, 2, "", "requis"},
	}
	for _, c := range cas {
		var out, errOut bytes.Buffer
		if code := execute(context.Background(), c.args, noEnv, &out, &errOut); code != c.code {
			t.Errorf("%v : code %d, attendu %d", c.args, code, c.code)
		}
		if !strings.Contains(out.String(), c.out) || !strings.Contains(errOut.String(), c.err) {
			t.Errorf("%v : sortie inattendue %q / %q", c.args, out.String(), errOut.String())
		}
	}
}

func TestHealthcheck(t *testing.T) {
	dir := t.TempDir()
	check := func() int {
		var o, e bytes.Buffer
		return execute(context.Background(), []string{"healthcheck", "-state", dir}, noEnv, &o, &e)
	}
	if check() != 1 {
		t.Error("sans témoin : malsain")
	}
	file := filepath.Join(dir, healthFile)
	_ = os.WriteFile(file, []byte("x"), 0o600)
	if check() != 0 {
		t.Error("témoin récent : sain")
	}
	old := time.Now().Add(-10 * time.Minute)
	_ = os.Chtimes(file, old, old)
	if check() != 1 {
		t.Error("témoin périmé : malsain")
	}
	var o, e bytes.Buffer
	if execute(context.Background(), []string{"healthcheck"}, envOf(map[string]string{"RELAIS_AGENT_STATE_DIR": dir}), &o, &e) != 1 {
		t.Error("répertoire par variable d'environnement")
	}
}

func TestReadToken(t *testing.T) {
	f := filepath.Join(t.TempDir(), "jeton")
	_ = os.WriteFile(f, []byte(" secret \n"), 0o600)
	if tok, err := readToken(f, noEnv); err != nil || tok != "secret" {
		t.Errorf("fichier : %q %v", tok, err)
	}
	if _, err := readToken(filepath.Join(t.TempDir(), "absent"), noEnv); err == nil {
		t.Error("fichier absent")
	}
	if tok, _ := readToken("", envOf(map[string]string{"RELAIS_AGENT_TOKEN": " env "})); tok != "env" {
		t.Errorf("variable : %q", tok)
	}
}

// fakeConsole : autorité + console minimale qui signe les CSR (protocole réel, données synthétiques).
type fakeConsole struct {
	srv      *httptest.Server
	pin      string
	renewals atomic.Int32
	beats    atomic.Int32
}

func newFakeConsole(t *testing.T) *fakeConsole {
	t.Helper()
	caKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	caTpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "CA"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	caDER, _ := x509.CreateCertificate(rand.Reader, caTpl, caTpl, &caKey.PublicKey, caKey)
	ca, _ := x509.ParseCertificate(caDER)
	srvKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	srvDER, _ := x509.CreateCertificate(rand.Reader, &x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "console"}, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour), ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}, ca, &srvKey.PublicKey, caKey)
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	sign := func(csrPEM string) string {
		block, _ := pem.Decode([]byte(csrPEM))
		csr, err := x509.ParseCertificateRequest(block.Bytes)
		if err != nil {
			return ""
		}
		der, _ := x509.CreateCertificate(rand.Reader, &x509.Certificate{SerialNumber: big.NewInt(time.Now().UnixNano()), Subject: pkix.Name{CommonName: "agent"}, NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(90 * 24 * time.Hour), ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}}, ca, csr.PublicKey, caKey)
		return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
	}
	fc := &fakeConsole{}
	mux := http.NewServeMux()
	mux.HandleFunc("/agent/v1/enroll", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Token, CSR string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		if in.Token != "jeton-de-test-a-usage-unique" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(map[string]string{"agentId": "ag-1", "certificate": sign(in.CSR)})
	})
	mux.HandleFunc("/agent/v1/heartbeat", func(w http.ResponseWriter, r *http.Request) {
		if len(r.TLS.PeerCertificates) != 1 {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		fc.beats.Add(1)
		_, _ = w.Write([]byte(`{"intervalSeconds":30,"renewCertificate":true}`))
	})
	mux.HandleFunc("/agent/v1/renew", func(w http.ResponseWriter, r *http.Request) {
		var in struct{ CSR string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		fc.renewals.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]string{"certificate": sign(in.CSR)})
	})
	mux.HandleFunc("/agent/v1/poll", func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(300 * time.Millisecond):
		}
		_, _ = w.Write([]byte(`{"jobs":[]}`))
	})
	fc.srv = httptest.NewUnstartedServer(mux)
	fc.srv.TLS = &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{srvDER, caDER}, PrivateKey: srvKey}}, MinVersion: tls.VersionTLS13, ClientAuth: tls.RequestClientCert}
	fc.srv.StartTLS()
	t.Cleanup(fc.srv.Close)
	sum := sha256.Sum256(caDER)
	fc.pin = hex.EncodeToString(sum[:])
	return fc
}

func writePolicy(t *testing.T) string {
	t.Helper()
	root, _ := json.Marshal(t.TempDir())
	p := filepath.Join(t.TempDir(), "policy.json")
	_ = os.WriteFile(p, []byte(`{"resources":[{"id":"docs","kind":"files","label":"Docs","root":`+string(root)+`}]}`), 0o600)
	return p
}

func TestEnrollThenRun(t *testing.T) {
	fc := newFakeConsole(t)
	state := filepath.Join(t.TempDir(), "etat")
	tokenFile := filepath.Join(t.TempDir(), "jeton")
	_ = os.WriteFile(tokenFile, []byte("jeton-de-test-a-usage-unique\n"), 0o600)

	var out, errOut bytes.Buffer
	if code := execute(context.Background(), []string{"enroll", "-state", state, "-console", fc.srv.URL, "-ca-sha256", fc.pin, "-token-file", tokenFile}, noEnv, &out, &errOut); code != 0 {
		t.Fatalf("enrôlement : %d %s", code, errOut.String())
	}
	if strings.Contains(out.String()+errOut.String(), "jeton-de-test") {
		t.Fatal("le jeton ne doit jamais être affiché")
	}
	// Mauvais jeton : refusé, rien n'est écrit dans un autre répertoire d'état.
	bad := filepath.Join(t.TempDir(), "mauvais")
	_ = os.WriteFile(bad, []byte("jeton-de-test-incorrect-0000"), 0o600)
	other := filepath.Join(t.TempDir(), "autre")
	errOut.Reset()
	if code := execute(context.Background(), []string{"enroll", "-state", other, "-console", fc.srv.URL, "-ca-sha256", fc.pin, "-token-file", bad}, noEnv, &out, &errOut); code != 1 || !strings.Contains(errOut.String(), "impossible") {
		t.Fatalf("mauvais jeton : %d %s", code, errOut.String())
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan int, 1)
	errOut.Reset()
	go func() {
		done <- execute(ctx, []string{"run", "-state", state, "-policy", writePolicy(t)}, noEnv, &out, &errOut)
	}()
	deadline := time.Now().Add(10 * time.Second)
	for fc.renewals.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	cancel()
	if code := <-done; code != 0 {
		t.Fatalf("run : %d %s", code, errOut.String())
	}
	if fc.renewals.Load() == 0 || fc.beats.Load() == 0 {
		t.Fatalf("battement et renouvellement attendus : %d %d", fc.beats.Load(), fc.renewals.Load())
	}
	if _, err := os.Stat(filepath.Join(state, healthFile)); err != nil {
		t.Error("témoin de santé absent")
	}
	if code := execute(context.Background(), []string{"healthcheck", "-state", state}, noEnv, &out, &errOut); code != 0 {
		t.Error("l'agent doit être sain après un battement")
	}
}

func TestRunEnrollsFromEnvironment(t *testing.T) {
	fc := newFakeConsole(t)
	state := filepath.Join(t.TempDir(), "etat")
	ctx, cancel := context.WithCancel(context.Background())
	env := envOf(map[string]string{"RELAIS_AGENT_TOKEN": "jeton-de-test-a-usage-unique", "RELAIS_AGENT_CONSOLE_URL": fc.srv.URL, "RELAIS_AGENT_CA_SHA256": fc.pin})
	var out, errOut bytes.Buffer
	done := make(chan int, 1)
	go func() {
		done <- execute(ctx, []string{"run", "-state", state, "-policy", writePolicy(t)}, env, &out, &errOut)
	}()
	deadline := time.Now().Add(10 * time.Second)
	for fc.beats.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	cancel()
	if code := <-done; code != 0 || fc.beats.Load() == 0 {
		t.Fatalf("run : %d %s", code, errOut.String())
	}
}

func TestRunFailures(t *testing.T) {
	var out, errOut bytes.Buffer
	run := func(args []string, env env) int {
		errOut.Reset()
		return execute(context.Background(), args, env, &out, &errOut)
	}
	if run([]string{"run", "-state", t.TempDir(), "-policy", filepath.Join(t.TempDir(), "absente.json")}, noEnv) != 1 {
		t.Error("politique absente")
	}
	if run([]string{"run", "-state", t.TempDir(), "-policy", writePolicy(t)}, noEnv) != 1 || !strings.Contains(errOut.String(), "non enrôlé") {
		t.Errorf("agent non enrôlé : %s", errOut.String())
	}
	fc := newFakeConsole(t)
	bad := envOf(map[string]string{"RELAIS_AGENT_TOKEN": "jeton-incorrect-0000000000", "RELAIS_AGENT_CONSOLE_URL": fc.srv.URL, "RELAIS_AGENT_CA_SHA256": fc.pin})
	if run([]string{"run", "-state", t.TempDir(), "-policy", writePolicy(t)}, bad) != 1 {
		t.Error("enrôlement automatique refusé")
	}
	// Identité corrompue.
	state := t.TempDir()
	_ = os.WriteFile(filepath.Join(state, "identity.pem"), []byte("corrompue"), 0o600)
	if run([]string{"run", "-state", state, "-policy", writePolicy(t)}, noEnv) != 1 {
		t.Error("identité corrompue")
	}
}
