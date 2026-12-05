package sysinfo

import (
	"path/filepath"
	"runtime"
	"testing"
)

func TestFreeBytes(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "windows" {
		if FreeBytes(t.TempDir()) != nil {
			t.Fatal("non mesuré sur cette plateforme")
		}
		return
	}
	if n := FreeBytes(t.TempDir()); n == nil || *n <= 0 {
		t.Fatalf("espace libre attendu : %v", n)
	}
	if FreeBytes(filepath.Join(t.TempDir(), "absent", "x")) != nil {
		t.Error("répertoire absent : inconnu")
	}
	if runtime.GOOS == "windows" && FreeBytes("a\x00b") != nil {
		t.Error("chemin invalide")
	}
}
