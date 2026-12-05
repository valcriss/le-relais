package version

import "testing"

func TestStringParDefaut(t *testing.T) {
	if got := String(); got != "0.0.0-dev" {
		t.Fatalf("version = %q, attendu 0.0.0-dev", got)
	}
}

func TestStringInjectee(t *testing.T) {
	old := Version
	defer func() { Version = old }()
	Version = "1.2.3"
	if got := String(); got != "1.2.3" {
		t.Fatalf("version = %q, attendu 1.2.3", got)
	}
}
