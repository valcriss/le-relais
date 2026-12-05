package guard

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestRelPath(t *testing.T) {
	ok := map[string]string{
		"": ".", ".": ".", "a": "a", "a/b": "a/b", "a//b/": "a/b", "./a/./b": "a/b", "é/ü": "é/ü",
	}
	for in, want := range ok {
		got, err := RelPath(in)
		if err != nil || got != want {
			t.Errorf("RelPath(%q) = %q, %v ; attendu %q", in, got, err, want)
		}
	}
	bad := []string{
		"/etc/passwd", "..", "../x", "a/../../x", "a/..", `a\b`, "a\x00b",
		strings.Repeat("a", MaxPathLen+1), strings.Repeat("a", MaxSegmentLen+1),
	}
	for _, in := range bad {
		if _, err := RelPath(in); CodeOf(err) != CodeForbiddenPath {
			t.Errorf("RelPath(%q) doit être refusé, obtenu %v", in, err)
		}
	}
}

func TestParseRange(t *testing.T) {
	type c struct {
		h       string
		size    int64
		want    ByteRange
		partial bool
		fail    bool
	}
	cases := []c{
		{"", 10, ByteRange{0, 9}, false, false},
		{"", 0, ByteRange{}, false, false},
		{"bytes=0-3", 10, ByteRange{0, 3}, true, false},
		{"bytes=2-", 10, ByteRange{2, 9}, true, false},
		{"bytes=-4", 10, ByteRange{6, 9}, true, false},
		{"bytes=-50", 10, ByteRange{0, 9}, true, false},
		{"bytes=5-500", 10, ByteRange{5, 9}, true, false},
		{"bytes=-0", 10, ByteRange{}, false, true},
		{"bytes=-", 10, ByteRange{}, false, true},
		{"bytes=10-", 10, ByteRange{}, false, true},
		{"bytes=5-2", 10, ByteRange{}, false, true},
		{"bytes=0-1", 0, ByteRange{}, false, true},
		{"octets=0-1", 10, ByteRange{}, false, true},
		{"bytes=0", 10, ByteRange{}, false, true},
		{"bytes=a-2", 10, ByteRange{}, false, true},
		{"bytes=1-b", 10, ByteRange{}, false, true},
		{"bytes=0-1,3-4", 10, ByteRange{}, false, true},
		{"bytes=99999999999999999999-", 10, ByteRange{}, false, true},
	}
	for _, k := range cases {
		got, partial, err := ParseRange(k.h, k.size)
		if k.fail {
			if CodeOf(err) != CodeRange {
				t.Errorf("%q/%d : refus attendu, obtenu %v", k.h, k.size, err)
			}
			continue
		}
		if err != nil || got != k.want || partial != k.partial {
			t.Errorf("%q/%d : %v %v %v ; attendu %v %v", k.h, k.size, got, partial, err, k.want, k.partial)
		}
	}
}

func TestErrors(t *testing.T) {
	if CodeOf(Fail(CodeExpired)) != CodeExpired || Fail("x").Error() != "x" {
		t.Fatal("code d'erreur")
	}
	if CodeOf(errors.New("détail local /srv/secret")) != CodeInternal {
		t.Fatal("une erreur inattendue ne doit révéler aucun détail")
	}
}

func TestReplay(t *testing.T) {
	now := time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	r := NewReplay(clock, 2)
	exp := func(d time.Duration) string { return now.Add(d).Format(time.RFC3339) }

	if err := r.Admit("j1", exp(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if CodeOf(r.Admit("j1", exp(time.Minute))) != CodeReplay {
		t.Error("un ordre rejoué doit être refusé")
	}
	if CodeOf(r.Admit("j2", exp(-time.Second))) != CodeExpired {
		t.Error("un ordre expiré doit être refusé")
	}
	if CodeOf(r.Admit("j2", exp(time.Hour))) != CodeBadJob {
		t.Error("une échéance trop lointaine doit être refusée")
	}
	for _, id := range []string{"", strings.Repeat("x", 65)} {
		if CodeOf(r.Admit(id, exp(time.Minute))) != CodeBadJob {
			t.Errorf("identifiant %q invalide", id)
		}
	}
	if CodeOf(r.Admit("j2", "demain")) != CodeBadJob {
		t.Error("échéance illisible")
	}
	if err := r.Admit("j2", exp(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if CodeOf(r.Admit("j3", exp(time.Minute))) != CodeBadJob {
		t.Error("la mémoire est bornée")
	}
	// Après l'échéance, les identifiants sont oubliés (mémoire libérée) — et l'ordre est de toute façon expiré.
	now = now.Add(2 * time.Minute)
	if err := r.Admit("j1", exp(time.Minute)); err != nil {
		t.Errorf("identifiant périmé réutilisable : %v", err)
	}
}
