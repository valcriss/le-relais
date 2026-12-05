package console

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type pki struct {
	ca      *x509.Certificate
	caKey   *ecdsa.PrivateKey
	caPEM   []byte
	pin     string
	server  tls.Certificate
	client  tls.Certificate
	clients *x509.CertPool
}

func issue(t *testing.T, tpl *x509.Certificate, parent *x509.Certificate, pub *ecdsa.PublicKey, signer *ecdsa.PrivateKey) *x509.Certificate {
	t.Helper()
	tpl.SerialNumber = big.NewInt(time.Now().UnixNano())
	tpl.NotBefore = time.Now().Add(-time.Hour)
	tpl.NotAfter = time.Now().Add(time.Hour)
	der, err := x509.CreateCertificate(rand.Reader, tpl, parent, pub, signer)
	if err != nil {
		t.Fatal(err)
	}
	c, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func newPKI(t *testing.T) *pki {
	t.Helper()
	key := func() *ecdsa.PrivateKey {
		k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		return k
	}
	caKey := key()
	caTpl := &x509.Certificate{Subject: pkix.Name{CommonName: "CA de test"}, IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	ca := issue(t, caTpl, caTpl, &caKey.PublicKey, caKey)
	srvKey, cliKey := key(), key()
	srv := issue(t, &x509.Certificate{
		Subject: pkix.Name{CommonName: "console"}, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")},
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, KeyUsage: x509.KeyUsageDigitalSignature,
	}, ca, &srvKey.PublicKey, caKey)
	cli := issue(t, &x509.Certificate{
		Subject: pkix.Name{CommonName: "agent"}, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}, KeyUsage: x509.KeyUsageDigitalSignature,
	}, ca, &cliKey.PublicKey, caKey)
	sum := sha256.Sum256(ca.Raw)
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	return &pki{
		ca: ca, caKey: caKey, pin: hex.EncodeToString(sum[:]), clients: pool,
		caPEM:  pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: ca.Raw}),
		server: tls.Certificate{Certificate: [][]byte{srv.Raw, ca.Raw}, PrivateKey: srvKey},
		client: tls.Certificate{Certificate: [][]byte{cli.Raw}, PrivateKey: cliKey},
	}
}

func (p *pki) serve(t *testing.T, h http.HandlerFunc, chain bool) *httptest.Server {
	t.Helper()
	srv := httptest.NewUnstartedServer(h)
	cert := p.server
	if !chain {
		cert.Certificate = cert.Certificate[:1]
	}
	srv.TLS = &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS13, ClientAuth: tls.VerifyClientCertIfGiven, ClientCAs: p.clients}
	srv.StartTLS()
	t.Cleanup(srv.Close)
	return srv
}

func (p *pki) client_(t *testing.T, url string) *Client {
	t.Helper()
	c, err := New(url, p.clients, func() (*tls.Certificate, error) { return &p.client, nil })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	return c
}

func TestEnroll(t *testing.T) {
	p := newPKI(t)
	var got map[string]any
	srv := p.serve(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/agent/v1/enroll" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"agentId":"ag-1","certificate":"CERT"}`))
	}, true)
	res, err := Enroll(context.Background(), srv.URL, strings.ToUpper(p.pin[:2])+":"+p.pin[2:], "jeton-a-usage-unique", "CSR", "1.2.3")
	if err != nil {
		t.Fatal(err)
	}
	if res.AgentID != "ag-1" || res.Certificate != "CERT" || string(res.CAPEM) != string(p.caPEM) {
		t.Fatalf("résultat : %+v", res)
	}
	if got["token"] != "jeton-a-usage-unique" || got["csr"] != "CSR" || got["version"] != "1.2.3" || got["proto"] != float64(Proto) {
		t.Fatalf("corps envoyé : %v", got)
	}
}

func TestEnrollRefusals(t *testing.T) {
	p := newPKI(t)
	other := newPKI(t)
	reply := func(status int, body string) *httptest.Server {
		return p.serve(t, func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(body))
		}, true)
	}
	ctx := context.Background()
	call := func(url, pin string) error {
		_, err := Enroll(ctx, url, pin, "jeton", "CSR", "1")
		return err
	}
	if err := call(reply(401, "").URL, p.pin); err == nil || !strings.Contains(err.Error(), "jeton") {
		t.Errorf("401 : %v", err)
	}
	if err := call(reply(409, "").URL, p.pin); !errors.Is(err, ErrIncompatible) {
		t.Errorf("409 : %v", err)
	}
	if err := call(reply(500, "").URL, p.pin); err == nil {
		t.Error("500")
	}
	if err := call(reply(201, "pas du json").URL, p.pin); err == nil {
		t.Error("réponse illisible")
	}
	if err := call(reply(201, `{"agentId":"","certificate":""}`).URL, p.pin); err == nil {
		t.Error("réponse vide")
	}
	// Autorité non épinglée, chaîne sans autorité, mauvais nom d'hôte, URL ou empreinte invalides.
	if err := call(reply(201, "{}").URL, other.pin); err == nil || !strings.Contains(err.Error(), "empreinte") {
		t.Errorf("mauvaise empreinte : %v", err)
	}
	bare := p.serve(t, func(http.ResponseWriter, *http.Request) {}, false)
	if err := call(bare.URL, p.pin); err == nil || !strings.Contains(err.Error(), "autorité") {
		t.Errorf("sans autorité : %v", err)
	}
	if err := call(strings.Replace(reply(201, "{}").URL, "127.0.0.1", "localhost", 1), p.pin); err == nil {
		t.Error("le nom d'hôte doit correspondre au certificat")
	}
	if err := call("http://127.0.0.1:1", p.pin); err == nil {
		t.Error("http refusé")
	}
	if err := call(reply(201, "{}").URL, "abcd"); err == nil {
		t.Error("empreinte trop courte")
	}
	if err := call("https://127.0.0.1:1", p.pin); err == nil {
		t.Error("connexion impossible")
	}
	if _, err := Enroll(ctx, "://", p.pin, "j", "c", "1"); err == nil {
		t.Error("URL illisible")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := Enroll(cancelled, reply(201, "{}").URL, p.pin, "j", "c", "1"); err == nil {
		t.Error("contexte annulé")
	}
}

func TestPinnedAuthorityRejectsBrokenInput(t *testing.T) {
	p := newPKI(t)
	if _, err := pinnedAuthority([][]byte{p.server.Certificate[0], []byte("pas un certificat")}, hex.EncodeToString(sha256Sum([]byte("pas un certificat"))), "127.0.0.1"); err == nil {
		t.Error("autorité illisible")
	}
	if _, err := pinnedAuthority([][]byte{[]byte("pas un certificat"), p.ca.Raw}, p.pin, "127.0.0.1"); err == nil {
		t.Error("certificat serveur illisible")
	}
	// Un certificat client (mauvais usage) ne peut pas servir de certificat serveur.
	if _, err := pinnedAuthority([][]byte{p.client.Certificate[0], p.ca.Raw}, p.pin, "127.0.0.1"); err == nil {
		t.Error("usage serveur requis")
	}
}

func sha256Sum(b []byte) []byte { s := sha256.Sum256(b); return s[:] }

func TestClientProtocol(t *testing.T) {
	p := newPKI(t)
	var seen struct {
		hb     Heartbeat
		meta   map[string]any
		status string
		body   string
		peer   string
	}
	srv := p.serve(t, func(w http.ResponseWriter, r *http.Request) {
		if len(r.TLS.PeerCertificates) == 1 {
			seen.peer = r.TLS.PeerCertificates[0].Subject.CommonName
		}
		switch {
		case r.URL.Path == "/agent/v1/heartbeat":
			_ = json.NewDecoder(r.Body).Decode(&seen.hb)
			_, _ = w.Write([]byte(`{"intervalSeconds":30,"renewCertificate":true}`))
		case r.URL.Path == "/agent/v1/poll":
			_, _ = w.Write([]byte(`{"jobs":[{"id":"j1","kind":"fs.list","resourceId":"docs","path":"a","expiresAt":"2026-12-05T10:00:00Z"}]}`))
		case strings.HasSuffix(r.URL.Path, "/result"):
			seen.status = r.Header.Get("x-relais-status")
			if m := r.Header.Get("x-relais-meta"); m != "" {
				raw, _ := base64.StdEncoding.DecodeString(m)
				_ = json.Unmarshal(raw, &seen.meta)
			}
			b, _ := io.ReadAll(r.Body)
			seen.body = string(b)
			w.WriteHeader(http.StatusNoContent)
		case r.URL.Path == "/agent/v1/renew":
			_, _ = w.Write([]byte(`{"certificate":"NOUVEAU"}`))
		default:
			http.NotFound(w, r)
		}
	}, false)
	c := p.client_(t, srv.URL)
	ctx := context.Background()
	free := int64(42)
	reply, err := c.Heartbeat(ctx, Heartbeat{Version: "1", Proto: Proto, Resources: []HeartbeatResource{{ID: "docs", Kind: "files", Label: "Docs", Available: true, FreeBytes: &free}}})
	if err != nil || reply.IntervalSeconds != 30 || !reply.RenewCertificate || seen.peer != "agent" || len(seen.hb.Resources) != 1 {
		t.Fatalf("heartbeat : %+v %v %+v", reply, err, seen)
	}
	jobs, err := c.Poll(ctx, 25*time.Second)
	if err != nil || len(jobs) != 1 || jobs[0].ID != "j1" || jobs[0].ResourceID != "docs" {
		t.Fatalf("poll : %+v %v", jobs, err)
	}
	if err := c.Result(ctx, "j/1", "ok", map[string]any{"size": 3}, strings.NewReader("abc")); err != nil || seen.status != "ok" || seen.body != "abc" || seen.meta["size"] != float64(3) {
		t.Fatalf("result : %v %+v", err, seen)
	}
	if err := c.Result(ctx, "j1", "not_found", nil, nil); err != nil || seen.status != "not_found" || seen.body != "" {
		t.Fatalf("result erreur : %v %+v", err, seen)
	}
	if cert, err := c.Renew(ctx, "CSR"); err != nil || cert != "NOUVEAU" {
		t.Fatalf("renew : %q %v", cert, err)
	}
}

func TestClientErrors(t *testing.T) {
	p := newPKI(t)
	status, body := 200, "{}"
	srv := p.serve(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}, false)
	c := p.client_(t, srv.URL)
	ctx := context.Background()
	hb := Heartbeat{Version: "1", Proto: Proto}

	status = 401
	if _, err := c.Heartbeat(ctx, hb); !errors.Is(err, ErrUnauthorized) {
		t.Errorf("401 : %v", err)
	}
	status = 409
	if _, err := c.Poll(ctx, time.Second); !errors.Is(err, ErrIncompatible) {
		t.Errorf("409 : %v", err)
	}
	status = 500
	if err := c.Result(ctx, "j", "ok", nil, nil); err == nil {
		t.Error("500")
	}
	status, body = 200, "pas du json"
	if _, err := c.Poll(ctx, time.Second); err == nil {
		t.Error("poll illisible")
	}
	if _, err := c.Heartbeat(ctx, hb); err == nil {
		t.Error("heartbeat illisible")
	}
	if _, err := c.Renew(ctx, "CSR"); err == nil {
		t.Error("renew illisible")
	}
	if err := c.Result(ctx, "j", "ok", map[string]any{"x": make(chan int)}, nil); err == nil {
		t.Error("métadonnées non sérialisables")
	}
	if err := c.postJSON(ctx, "/x", make(chan int), nil); err == nil {
		t.Error("corps non sérialisable")
	}
	if err := c.postJSON(ctx, "/x", map[string]int{}, nil); err != nil {
		t.Errorf("sans réponse attendue : %v", err)
	}
	if _, err := c.do(ctx, "BAD METHOD", "/x", nil, nil); err == nil {
		t.Error("méthode invalide")
	}
	// Serveur sans certificat client reconnu : la connexion TLS échoue.
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := c.Poll(cancelled, time.Second); err == nil {
		t.Error("contexte annulé")
	}
	if _, err := New("http://x", p.clients, nil); err == nil {
		t.Error("https requis")
	}
	if _, err := New("https://", p.clients, nil); err == nil {
		t.Error("hôte requis")
	}
}

func TestClientRejectsUnknownServer(t *testing.T) {
	p, other := newPKI(t), newPKI(t)
	srv := other.serve(t, func(http.ResponseWriter, *http.Request) {}, false)
	c := p.client_(t, srv.URL)
	if _, err := c.Poll(context.Background(), time.Second); err == nil {
		t.Error("une console signée par une autre autorité doit être refusée")
	}
}

func TestRotateUsesTheNewCertificate(t *testing.T) {
	p := newPKI(t)
	var seen []string
	srv := p.serve(t, func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.TLS.PeerCertificates[0].Subject.CommonName)
		_, _ = w.Write([]byte(`{"jobs":[]}`))
	}, false)
	first := p.client
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	cert := issue(t, &x509.Certificate{Subject: pkix.Name{CommonName: "agent-renouvele"}, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}, KeyUsage: x509.KeyUsageDigitalSignature}, p.ca, &key.PublicKey, p.caKey)
	current := &first
	c, err := New(srv.URL, p.clients, func() (*tls.Certificate, error) { return current, nil })
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	ctx := context.Background()
	if _, err := c.Poll(ctx, time.Second); err != nil {
		t.Fatal(err)
	}
	current = &tls.Certificate{Certificate: [][]byte{cert.Raw}, PrivateKey: key}
	// Sans rotation, la connexion persistante présente encore l'ancien certificat.
	if _, err := c.Poll(ctx, time.Second); err != nil {
		t.Fatal(err)
	}
	c.Rotate()
	if _, err := c.Poll(ctx, time.Second); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 3 || seen[0] != "agent" || seen[1] != "agent" || seen[2] != "agent-renouvele" {
		t.Fatalf("identités présentées : %v", seen)
	}
}
