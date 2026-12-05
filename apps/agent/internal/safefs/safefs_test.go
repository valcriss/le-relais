package safefs

import (
	"bytes"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/valcriss/le-relais/apps/agent/internal/guard"
)

// fixture crée une arborescence synthétique : aucune donnée réelle.
func fixture(t *testing.T) (string, *Root) {
	t.Helper()
	dir := t.TempDir()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Join(dir, "photos", "2026"), 0o755))
	must(os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("bonjour"), 0o600))
	must(os.WriteFile(filepath.Join(dir, "faux.pdf"), []byte("pas un pdf"), 0o600))
	must(os.WriteFile(filepath.Join(dir, "vide.txt"), nil, 0o600))
	must(os.WriteFile(filepath.Join(dir, "binaire.bin"), []byte{1, 2, 3}, 0o600))
	must(os.WriteFile(filepath.Join(dir, "photos", "a.png"), pngBytes(t, 40, 20), 0o600))
	root, err := Open(dir)
	must(err)
	t.Cleanup(func() { root.Close() })
	return dir, root
}

func pngBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for x := 0; x < w; x++ {
		for y := 0; y < h; y++ {
			img.Set(x, y, color.NRGBA{R: uint8(x * 6), G: uint8(y * 12), B: 90, A: 128})
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func code(err error) string { return guard.CodeOf(err) }

func TestListSortsAndDescribes(t *testing.T) {
	_, root := fixture(t)
	l, err := root.List(".")
	if err != nil || l.Truncated {
		t.Fatal(err, l)
	}
	names := []string{}
	byName := map[string]Entry{}
	for _, e := range l.Entries {
		names = append(names, e.Name)
		byName[e.Name] = e
	}
	if strings.Join(names, ",") != "binaire.bin,faux.pdf,notes.txt,photos,vide.txt" {
		t.Fatalf("ordre inattendu : %v", names)
	}
	if e := byName["photos"]; e.Type != "dir" || e.Size != 0 {
		t.Errorf("répertoire : %+v", e)
	}
	if e := byName["notes.txt"]; e.Type != "file" || e.Size != 7 || !e.SniffOK || e.ModifiedAt == 0 {
		t.Errorf("fichier texte : %+v", e)
	}
	if byName["faux.pdf"].SniffOK {
		t.Error("un faux PDF ne doit pas être prévisualisable")
	}
	if byName["binaire.bin"].SniffOK {
		t.Error("un type inconnu n'est jamais prévisualisable")
	}
	sub, err := root.List("photos")
	if err != nil || len(sub.Entries) != 2 || !sub.Entries[1].SniffOK && sub.Entries[1].Name == "a.png" {
		t.Fatalf("sous-liste : %v %v", sub, err)
	}
}

func TestListTruncates(t *testing.T) {
	_, root := fixture(t)
	old := MaxEntries
	MaxEntries = 2
	defer func() { MaxEntries = old }()
	l, err := root.List(".")
	if err != nil || !l.Truncated || len(l.Entries) != 2 {
		t.Fatalf("troncature : %+v %v", l, err)
	}
}

func TestListErrors(t *testing.T) {
	_, root := fixture(t)
	for in, want := range map[string]string{
		"absent":       guard.CodeNotFound,
		"notes.txt":    guard.CodeNotFound, // fichier et non répertoire
		"../dehors":    guard.CodeForbiddenPath,
		"photos/../..": guard.CodeForbiddenPath,
	} {
		if _, err := root.List(in); code(err) != want {
			t.Errorf("List(%q) : %v, attendu %s", in, err, want)
		}
	}
}

func TestOpenRootUnavailable(t *testing.T) {
	if _, err := Open(filepath.Join(t.TempDir(), "absent")); code(err) != guard.CodeUnavailable {
		t.Fatalf("racine absente : %v", err)
	}
}

func TestSymlinksAreNeverServed(t *testing.T) {
	dir, root := fixture(t)
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "evasion")); err != nil {
		t.Skip("liens symboliques non disponibles sur cette plateforme :", err)
	}
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(dir, "lien.txt")); err != nil {
		t.Fatal(err)
	}
	l, _ := root.List(".")
	for _, e := range l.Entries {
		if e.Name == "evasion" || e.Name == "lien.txt" {
			t.Errorf("lien symbolique listé : %s", e.Name)
		}
	}
	for _, p := range []string{"evasion", "lien.txt", "evasion/secret.txt"} {
		if f, err := root.OpenFile(p); err == nil {
			f.Close()
			t.Errorf("OpenFile(%q) doit échouer", p)
		}
	}
	if _, err := root.List("evasion"); err == nil {
		t.Error("List d'un lien sortant doit échouer")
	}
}

func TestOpenFile(t *testing.T) {
	_, root := fixture(t)
	f, err := root.OpenFile("notes.txt")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if f.Size != 7 || f.Name != "notes.txt" || string(f.Head()) != "bonjour" {
		t.Fatalf("fichier : %+v", f)
	}
	got, _ := io.ReadAll(f.Reader(guard.ByteRange{Start: 2, End: 4}))
	if string(got) != "njo" {
		t.Errorf("plage : %q", got)
	}
	all, err := f.ReadAll(100)
	if err != nil || string(all) != "bonjour" {
		t.Errorf("ReadAll : %q %v", all, err)
	}
	if _, err := f.ReadAll(3); code(err) != guard.CodeTooLarge {
		t.Errorf("limite : %v", err)
	}
	for in, want := range map[string]string{
		".":         guard.CodeNotRegular,
		"photos":    guard.CodeNotRegular,
		"absent":    guard.CodeNotFound,
		"../dehors": guard.CodeForbiddenPath,
	} {
		if g, err := root.OpenFile(in); err == nil {
			g.Close()
			t.Errorf("OpenFile(%q) doit échouer", in)
		} else if code(err) != want {
			t.Errorf("OpenFile(%q) : %v, attendu %s", in, err, want)
		}
	}
}

func TestThumbnail(t *testing.T) {
	dir, root := fixture(t)
	f, err := root.OpenFile("photos/a.png")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	jpg, err := f.Thumbnail()
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(bytes.NewReader(jpg))
	if err != nil || img.Bounds().Dx() != 40 || img.Bounds().Dy() != 20 {
		t.Fatalf("petite image : jamais agrandie (%v %v)", img.Bounds(), err)
	}

	// Réduction paysage, portrait, JPEG et GIF.
	wide := encode(t, "png", 800, 200)
	tall := encode(t, "jpg", 100, 900)
	small := encode(t, "gif", 10, 10)
	for name, c := range map[string]struct {
		raw  []byte
		w, h int
	}{"large.png": {wide, 320, 80}, "haute.jpg": {tall, 35, 320}, "petite.gif": {small, 10, 10}} {
		if err := os.WriteFile(filepath.Join(dir, name), c.raw, 0o600); err != nil {
			t.Fatal(err)
		}
		g, err := root.OpenFile(name)
		if err != nil {
			t.Fatal(err)
		}
		out, err := g.Thumbnail()
		g.Close()
		if err != nil {
			t.Fatalf("%s : %v", name, err)
		}
		im, _ := jpeg.Decode(bytes.NewReader(out))
		if im.Bounds().Dx() != c.w || im.Bounds().Dy() != c.h {
			t.Errorf("%s : %v, attendu %dx%d", name, im.Bounds(), c.w, c.h)
		}
	}
}

func encode(t *testing.T, kind string, w, h int) []byte {
	t.Helper()
	img := image.NewPaletted(image.Rect(0, 0, w, h), color.Palette{color.White, color.Black, color.RGBA{200, 10, 10, 255}})
	for i := range img.Pix {
		img.Pix[i] = uint8(i % 3)
	}
	var b bytes.Buffer
	var err error
	switch kind {
	case "png":
		err = png.Encode(&b, img)
	case "jpg":
		err = jpeg.Encode(&b, img, nil)
	default:
		err = gif.Encode(&b, img, nil)
	}
	if err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestThumbnailRefusals(t *testing.T) {
	dir, root := fixture(t)
	huge := image.NewGray(image.Rect(0, 0, 5000, 5000)) // 25 Mpx : au-delà de la limite, mais très compressible
	var hb bytes.Buffer
	if err := png.Encode(&hb, huge); err != nil {
		t.Fatal(err)
	}
	truncated := pngBytes(t, 64, 64)
	truncated = truncated[:len(truncated)/2]
	files := map[string][]byte{
		"enorme.png":   hb.Bytes(),
		"tronquee.png": truncated,
		"faux.png":     []byte("pas une image du tout"),
		"notes.bmp":    pngBytes(t, 4, 4),
	}
	for name, raw := range files {
		if err := os.WriteFile(filepath.Join(dir, name), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	want := map[string]string{
		"enorme.png":   guard.CodeTooLarge,
		"tronquee.png": guard.CodeNotRegular,
		"faux.png":     guard.CodeNotRegular,
		"notes.bmp":    guard.CodeNotRegular,
		"notes.txt":    guard.CodeNotRegular,
	}
	for name, c := range want {
		f, err := root.OpenFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.Thumbnail(); code(err) != c {
			t.Errorf("%s : %v, attendu %s", name, err, c)
		}
		f.Close()
	}
	// Source trop volumineuse (octets) : refusée avant lecture.
	f, _ := root.OpenFile("photos/a.png")
	f.Size = MaxThumbSourceBytes + 1
	if _, err := f.Thumbnail(); code(err) != guard.CodeTooLarge {
		t.Errorf("source trop grosse : %v", err)
	}
	f.Close()
	if _, err := Thumbnail(nil); code(err) != guard.CodeTooLarge {
		t.Errorf("entrée vide : %v", err)
	}
}

func TestSniff(t *testing.T) {
	jpeg3 := []byte{0xff, 0xd8, 0xff, 0xe0}
	cases := []struct {
		name string
		head []byte
		ok   bool
	}{
		{"a.pdf", []byte("%PDF-1.7"), true}, {"a.PDF", []byte("%PDF-1.7"), true}, {"a.pdf", []byte("<html>"), false},
		{"a.png", []byte{0x89, 0x50, 0x4e, 0x47, 0x0d}, true}, {"a.png", jpeg3, false},
		{"a.jpg", jpeg3, true}, {"a.jpeg", jpeg3, true}, {"a.jpg", []byte("GIF89a"), false},
		{"a.gif", []byte("GIF89a"), true}, {"a.gif", jpeg3, false},
		{"a.webp", []byte("RIFF\x00\x00\x00\x00WEBPVP8 "), true}, {"a.webp", []byte("RIFF\x00\x00\x00\x00WAVEfmt "), false},
		{"a.webp", []byte("RIFF"), false},
		{"a.txt", []byte("du texte accentué é"), true}, {"a.md", []byte("# titre"), true},
		{"a.txt", []byte{'a', 0, 'b'}, false}, {"a.txt", []byte{0xff, 0xfe, 0xfd, 'a'}, false},
		{"a.txt", append([]byte("ok "), 0xc3), true}, // caractère UTF-8 coupé par la fin du tampon
		{"a.mp3", []byte{1}, true}, {"a.mp4", nil, true},
		{"a.exe", []byte("MZ"), false}, {"sans-extension", []byte("x"), false}, {"a.", []byte("x"), false},
	}
	for _, c := range cases {
		if SniffOK(c.name, c.head) != c.ok {
			t.Errorf("SniffOK(%q, %q) = %v", c.name, c.head, !c.ok)
		}
		if got := SniffRelevant(c.name); got != (c.name != "a.exe" && c.name != "sans-extension" && c.name != "a.") {
			t.Errorf("SniffRelevant(%q) = %v", c.name, got)
		}
	}
}
