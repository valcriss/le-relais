// Package console implémente le protocole de l'agent vers la console : HTTPS TLS 1.3 avec certificat client (mTLS),
// toujours à l'initiative de l'agent (connexion sortante) ; la console ne se connecte jamais à l'agent.
package console

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Proto est la version du protocole ; la console refuse un agent d'une version différente.
const Proto = 1

// ErrUnauthorized : certificat refusé (révoqué, expiré ou inconnu).
var ErrUnauthorized = errors.New("certificat refusé par la console")

// ErrIncompatible : version de protocole non prise en charge.
var ErrIncompatible = errors.New("version de protocole incompatible")

// Job est un ordre de lecture reçu de la console.
type Job struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	ResourceID string `json:"resourceId"`
	Path       string `json:"path"`
	Range      string `json:"range"`
	ExpiresAt  string `json:"expiresAt"`
	// Args : arguments des ordres de sauvegarde (cmd.run, fs.pack, pack.build, dest.*, stage.*), validés par l'agent.
	Args json.RawMessage `json:"args"`
}

// HeartbeatResource décrit une ressource locale déclarée à la console.
type HeartbeatResource struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Label     string `json:"label"`
	Available bool   `json:"available"`
	FreeBytes *int64 `json:"freeBytes,omitempty"`
	// Disruptive : la commande interrompt un service (arrêt, redémarrage).
	Disruptive bool `json:"disruptive,omitempty"`
}

// Heartbeat est le battement de cœur : version, santé et ressources.
type Heartbeat struct {
	Version   string              `json:"version"`
	Proto     int                 `json:"proto"`
	Health    map[string]any      `json:"health"`
	Resources []HeartbeatResource `json:"resources"`
}

// HeartbeatReply est la réponse de la console.
type HeartbeatReply struct {
	IntervalSeconds  int  `json:"intervalSeconds"`
	RenewCertificate bool `json:"renewCertificate"`
}

// Client dialogue avec la console.
type Client struct {
	base  *url.URL
	mu    sync.RWMutex
	http  *http.Client
	build func() *http.Client
}

// New crée un client mTLS. `getCert` fournit le certificat client courant (remplacé sans reconnexion au renouvellement).
func New(consoleURL string, roots *x509.CertPool, getCert func() (*tls.Certificate, error)) (*Client, error) {
	u, err := parseURL(consoleURL)
	if err != nil {
		return nil, err
	}
	cfg := &tls.Config{
		MinVersion: tls.VersionTLS13,
		RootCAs:    roots,
		ServerName: u.Hostname(),
		GetClientCertificate: func(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
			return getCert()
		},
	}
	build := func() *http.Client {
		// Délai d'inactivité borné : une connexion ouverte avec un ancien certificat ne survit pas longtemps.
		return &http.Client{Transport: &http.Transport{TLSClientConfig: cfg.Clone(), IdleConnTimeout: 30 * time.Second}}
	}
	return &Client{base: u, http: build(), build: build}, nil
}

// Rotate abandonne les connexions existantes : l'identité (certificat client) est vérifiée à l'établissement de
// la connexion TLS, une connexion ouverte avant un renouvellement présenterait encore l'ancien certificat, refusé.
func (c *Client) Rotate() {
	c.mu.Lock()
	old := c.http
	c.http = c.build()
	c.mu.Unlock()
	old.CloseIdleConnections()
}

func (c *Client) current() *http.Client {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.http
}

func parseURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" {
		return nil, errors.New("URL de la console invalide (https requis)")
	}
	u.Path, u.RawQuery, u.Fragment = "", "", ""
	return u, nil
}

// Close ferme les connexions inactives.
func (c *Client) Close() { c.current().CloseIdleConnections() }

func (c *Client) do(ctx context.Context, method, path string, body io.Reader, hdr map[string]string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.base.String()+path, body)
	if err != nil {
		return nil, err
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := c.current().Do(req)
	if err != nil {
		return nil, err
	}
	switch resp.StatusCode {
	case http.StatusUnauthorized:
		resp.Body.Close()
		return nil, ErrUnauthorized
	case http.StatusConflict:
		resp.Body.Close()
		return nil, ErrIncompatible
	}
	if resp.StatusCode >= 300 {
		resp.Body.Close()
		return nil, fmt.Errorf("réponse inattendue de la console (%d)", resp.StatusCode)
	}
	return resp, nil
}

func (c *Client) postJSON(ctx context.Context, path string, in, out any) error {
	raw, err := json.Marshal(in)
	if err != nil {
		return err
	}
	resp, err := c.do(ctx, http.MethodPost, path, bytes.NewReader(raw), map[string]string{"content-type": "application/json"})
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if out == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(out)
}

// Heartbeat envoie l'état et reçoit la cadence.
func (c *Client) Heartbeat(ctx context.Context, hb Heartbeat) (HeartbeatReply, error) {
	var out HeartbeatReply
	err := c.postJSON(ctx, "/agent/v1/heartbeat", hb, &out)
	return out, err
}

// Poll attend des ordres (long-polling) pendant `wait` au plus.
func (c *Client) Poll(ctx context.Context, wait time.Duration) ([]Job, error) {
	resp, err := c.do(ctx, http.MethodGet, fmt.Sprintf("/agent/v1/poll?wait=%d", int(wait.Seconds())), nil, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var out struct {
		Jobs []Job `json:"jobs"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		return nil, err
	}
	return out.Jobs, nil
}

// Result renvoie le résultat d'un ordre : `status` vaut « ok » ou un code d'erreur stable ; le corps est diffusé.
func (c *Client) Result(ctx context.Context, jobID, status string, meta map[string]any, body io.Reader) error {
	hdr := map[string]string{"content-type": "application/octet-stream", "x-relais-status": status}
	if meta != nil {
		raw, err := json.Marshal(meta)
		if err != nil {
			return err
		}
		hdr["x-relais-meta"] = base64.StdEncoding.EncodeToString(raw)
	}
	if body == nil {
		body = http.NoBody
	}
	resp, err := c.do(ctx, http.MethodPost, "/agent/v1/jobs/"+url.PathEscape(jobID)+"/result", body, hdr)
	if err != nil {
		return err
	}
	resp.Body.Close()
	return nil
}

// Renew échange une nouvelle demande de certificat contre un certificat (l'ancien devient invalide).
func (c *Client) Renew(ctx context.Context, csr string) (certPEM string, err error) {
	var out struct {
		Certificate string `json:"certificate"`
	}
	if err := c.postJSON(ctx, "/agent/v1/renew", map[string]string{"csr": csr}, &out); err != nil {
		return "", err
	}
	return out.Certificate, nil
}

// EnrollResult est l'identité obtenue à l'enrôlement.
type EnrollResult struct {
	AgentID     string
	Certificate string
	CAPEM       []byte
}

// Enroll échange le jeton à usage unique contre un certificat. La console est authentifiée par l'EMPREINTE de son
// autorité (épinglée, saisie par l'opérateur) : la chaîne présentée doit contenir cette autorité et en être issue.
func Enroll(ctx context.Context, consoleURL, caSHA256, token, csr, version string) (*EnrollResult, error) {
	u, err := parseURL(consoleURL)
	if err != nil {
		return nil, err
	}
	pin := strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(caSHA256, ":", ""), " ", ""))
	if len(pin) != sha256.Size*2 {
		return nil, errors.New("empreinte d'autorité invalide (SHA-256 hexadécimal attendu)")
	}
	var caPEM []byte
	cfg := &tls.Config{
		MinVersion: tls.VersionTLS13,
		// La vérification standard est remplacée par l'épinglage ci-dessous (autorité interne, inconnue du système).
		InsecureSkipVerify: true, //nolint:gosec
		VerifyPeerCertificate: func(raw [][]byte, _ [][]*x509.Certificate) error {
			ca, err := pinnedAuthority(raw, pin, u.Hostname())
			if err != nil {
				return err
			}
			caPEM = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: ca.Raw})
			return nil
		},
	}
	hc := &http.Client{Transport: &http.Transport{TLSClientConfig: cfg}}
	defer hc.CloseIdleConnections()
	payload, _ := json.Marshal(map[string]any{"token": token, "csr": csr, "version": version, "proto": Proto})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String()+"/agent/v1/enroll", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("content-type", "application/json")
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		return nil, errors.New("jeton d'enrôlement refusé (inconnu, expiré ou déjà utilisé)")
	case resp.StatusCode == http.StatusConflict:
		return nil, ErrIncompatible
	case resp.StatusCode != http.StatusCreated:
		return nil, fmt.Errorf("enrôlement refusé (%d)", resp.StatusCode)
	}
	var out struct {
		AgentID     string `json:"agentId"`
		Certificate string `json:"certificate"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil || out.AgentID == "" || out.Certificate == "" {
		return nil, errors.New("réponse d'enrôlement invalide")
	}
	return &EnrollResult{AgentID: out.AgentID, Certificate: out.Certificate, CAPEM: caPEM}, nil
}

// pinnedAuthority retrouve dans la chaîne l'autorité dont l'empreinte est épinglée et vérifie que le certificat
// serveur en est issu, pour le nom demandé et l'usage « serveur ».
func pinnedAuthority(raw [][]byte, pin, host string) (*x509.Certificate, error) {
	if len(raw) < 2 {
		return nil, errors.New("la console ne présente pas son autorité")
	}
	var ca *x509.Certificate
	for _, r := range raw[1:] {
		sum := sha256.Sum256(r)
		if hex.EncodeToString(sum[:]) == pin {
			c, err := x509.ParseCertificate(r)
			if err != nil {
				return nil, err
			}
			ca = c
			break
		}
	}
	if ca == nil {
		return nil, errors.New("empreinte de l'autorité différente de celle attendue")
	}
	leaf, err := x509.ParseCertificate(raw[0])
	if err != nil {
		return nil, err
	}
	roots := x509.NewCertPool()
	roots.AddCert(ca)
	if _, err := leaf.Verify(x509.VerifyOptions{Roots: roots, DNSName: host, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}); err != nil {
		return nil, fmt.Errorf("certificat de la console refusé : %w", err)
	}
	return ca, nil
}
