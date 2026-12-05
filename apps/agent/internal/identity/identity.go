// Package identity conserve l'identité cryptographique de l'agent : clé privée ECDSA P-256 (qui ne quitte JAMAIS
// l'agent), certificat client signé par la console et autorité de confiance épinglée à l'enrôlement.
package identity

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

const (
	identityFile = "identity.pem" // certificat + clé : un seul fichier, remplacé atomiquement
	caFile       = "ca.pem"
	metaFile     = "agent.json"
)

// Meta est l'état non secret de l'agent.
type Meta struct {
	AgentID string `json:"agentId"`
	Console string `json:"console"`
}

// Identity est l'identité chargée.
type Identity struct {
	Meta
	Cert    tls.Certificate
	CA      *x509.CertPool
	Expires time.Time
}

// Store est le répertoire d'état de l'agent (volume dédié, droits restreints).
type Store struct{ Dir string }

// NewKey génère une clé ECDSA P-256.
func NewKey() (*ecdsa.PrivateKey, error) { return ecdsa.GenerateKey(elliptic.P256(), rand.Reader) }

// CSR construit une demande de certificat (le sujet est imposé par la console, qui ne lit que la clé publique).
func CSR(key *ecdsa.PrivateKey) (string, error) {
	der, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{
		SignatureAlgorithm: x509.ECDSAWithSHA256,
	}, key)
	if err != nil {
		return "", err
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE REQUEST", Bytes: der})), nil
}

// Enrolled indique si une identité est présente.
func (s Store) Enrolled() bool {
	_, err := os.Stat(filepath.Join(s.Dir, identityFile))
	return err == nil
}

func writeAtomic(path string, data []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// SaveCert enregistre (ou renouvelle) certificat et clé dans un seul fichier, remplacé atomiquement.
func (s Store) SaveCert(certPEM string, key *ecdsa.PrivateKey) error {
	if err := os.MkdirAll(s.Dir, 0o700); err != nil {
		return err
	}
	der, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return err
	}
	data := append([]byte(certPEM), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der})...)
	return writeAtomic(filepath.Join(s.Dir, identityFile), data)
}

// SaveEnrollment enregistre l'identité obtenue à l'enrôlement.
func (s Store) SaveEnrollment(m Meta, caPEM []byte) error {
	if err := os.MkdirAll(s.Dir, 0o700); err != nil {
		return err
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return err
	}
	if err := writeAtomic(filepath.Join(s.Dir, caFile), caPEM); err != nil {
		return err
	}
	return writeAtomic(filepath.Join(s.Dir, metaFile), raw)
}

// Load relit l'identité ; un certificat illisible ou une clé non concordante est une erreur.
func (s Store) Load() (*Identity, error) {
	raw, err := os.ReadFile(filepath.Join(s.Dir, identityFile))
	if err != nil {
		return nil, fmt.Errorf("identité absente : %w", err)
	}
	cert, err := tls.X509KeyPair(raw, raw)
	if err != nil {
		return nil, fmt.Errorf("identité invalide : %w", err)
	}
	leaf, err := x509.ParseCertificate(cert.Certificate[0])
	if err != nil {
		return nil, err
	}
	caPEM, err := os.ReadFile(filepath.Join(s.Dir, caFile))
	if err != nil {
		return nil, fmt.Errorf("autorité absente : %w", err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caPEM) {
		return nil, errors.New("autorité invalide")
	}
	metaRaw, err := os.ReadFile(filepath.Join(s.Dir, metaFile))
	if err != nil {
		return nil, err
	}
	var m Meta
	if err := json.Unmarshal(metaRaw, &m); err != nil {
		return nil, err
	}
	cert.Leaf = leaf
	return &Identity{Meta: m, Cert: cert, CA: pool, Expires: leaf.NotAfter}, nil
}
