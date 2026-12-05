package identity

import (
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func selfSigned(t *testing.T, key *ecdsa.PrivateKey) string {
	t.Helper()
	tpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "agent"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(48 * time.Hour), IsCA: true, BasicConstraintsValid: true}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}

func TestCSR(t *testing.T) {
	key, err := NewKey()
	if err != nil {
		t.Fatal(err)
	}
	csrPEM, err := CSR(key)
	if err != nil {
		t.Fatal(err)
	}
	block, _ := pem.Decode([]byte(csrPEM))
	csr, err := x509.ParseCertificateRequest(block.Bytes)
	if err != nil || csr.CheckSignature() != nil {
		t.Fatalf("CSR invalide : %v", err)
	}
	if !key.PublicKey.Equal(csr.PublicKey) {
		t.Error("la CSR doit porter la clé publique de l'agent")
	}
}

func TestStoreRoundTrip(t *testing.T) {
	s := Store{Dir: filepath.Join(t.TempDir(), "etat")}
	if s.Enrolled() {
		t.Fatal("pas encore enrôlé")
	}
	key, _ := NewKey()
	cert := selfSigned(t, key)
	if err := s.SaveEnrollment(Meta{AgentID: "ag-1", Console: "https://c:8443"}, []byte(cert)); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveCert(cert, key); err != nil {
		t.Fatal(err)
	}
	if !s.Enrolled() {
		t.Fatal("enrôlé")
	}
	id, err := s.Load()
	if err != nil || id.AgentID != "ag-1" || id.Console != "https://c:8443" || id.Expires.Before(time.Now()) || id.CA == nil {
		t.Fatalf("identité : %+v %v", id, err)
	}
	// Renouvellement : nouvelle clé, nouveau certificat, remplacement atomique.
	key2, _ := NewKey()
	if err := s.SaveCert(selfSigned(t, key2), key2); err != nil {
		t.Fatal(err)
	}
	id2, err := s.Load()
	if err != nil || id2.Cert.Leaf.Equal(id.Cert.Leaf) {
		t.Fatal("le certificat doit avoir changé")
	}
	if entries, _ := os.ReadDir(s.Dir); len(entries) != 3 {
		t.Errorf("aucun fichier temporaire ne doit subsister : %v", entries)
	}
}

func TestLoadFailures(t *testing.T) {
	key, _ := NewKey()
	cert := selfSigned(t, key)
	other, _ := NewKey()
	fresh := func() Store { return Store{Dir: t.TempDir()} }
	write := func(s Store, name, content string) {
		if err := os.WriteFile(filepath.Join(s.Dir, name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := fresh().Load(); err == nil {
		t.Error("identité absente")
	}
	s := fresh()
	write(s, identityFile, "n'importe quoi")
	if _, err := s.Load(); err == nil || !strings.Contains(err.Error(), "invalide") {
		t.Errorf("identité illisible : %v", err)
	}
	// Certificat et clé qui ne correspondent pas.
	s = fresh()
	if err := s.SaveCert(cert, other); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Load(); err == nil {
		t.Error("clé non concordante")
	}
	// Autorité absente, illisible ; méta absente, illisible.
	s = fresh()
	_ = s.SaveCert(cert, key)
	if _, err := s.Load(); err == nil {
		t.Error("autorité absente")
	}
	write(s, caFile, "rien")
	if _, err := s.Load(); err == nil {
		t.Error("autorité illisible")
	}
	write(s, caFile, cert)
	if _, err := s.Load(); err == nil {
		t.Error("méta absente")
	}
	write(s, metaFile, "{")
	if _, err := s.Load(); err == nil {
		t.Error("méta illisible")
	}
}

func TestSaveFailsWhenDirIsAFile(t *testing.T) {
	f := filepath.Join(t.TempDir(), "fichier")
	_ = os.WriteFile(f, nil, 0o600)
	s := Store{Dir: filepath.Join(f, "sous")}
	key, _ := NewKey()
	if s.SaveCert("x", key) == nil || s.SaveEnrollment(Meta{}, nil) == nil {
		t.Error("un répertoire d'état impossible doit être signalé")
	}
	// Écriture impossible dans un répertoire existant (fichier temporaire occupé par un répertoire).
	d := t.TempDir()
	_ = os.Mkdir(filepath.Join(d, identityFile+".tmp"), 0o700)
	if (Store{Dir: d}).SaveCert("x", key) == nil {
		t.Error("écriture impossible")
	}
	_ = os.Mkdir(filepath.Join(d, caFile+".tmp"), 0o700)
	if (Store{Dir: d}).SaveEnrollment(Meta{}, nil) == nil {
		t.Error("écriture de l'autorité impossible")
	}
	_ = os.Remove(filepath.Join(d, caFile+".tmp"))
	_ = os.Mkdir(filepath.Join(d, metaFile+".tmp"), 0o700)
	if (Store{Dir: d}).SaveEnrollment(Meta{}, nil) == nil {
		t.Error("écriture de la méta impossible")
	}
}
