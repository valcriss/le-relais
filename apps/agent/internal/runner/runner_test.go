package runner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/valcriss/le-relais/apps/agent/internal/console"
	"github.com/valcriss/le-relais/apps/agent/internal/guard"
	"github.com/valcriss/le-relais/apps/agent/internal/policy"
)

type result struct {
	id, status string
	meta       map[string]any
	body       []byte
}

type fakeLink struct {
	mu      sync.Mutex
	beats   int
	hbErr   error
	reply   console.HeartbeatReply
	last    console.Heartbeat
	polls   chan []console.Job
	pollErr error
	results chan result
}

func newLink() *fakeLink {
	return &fakeLink{polls: make(chan []console.Job, 8), results: make(chan result, 16), reply: console.HeartbeatReply{IntervalSeconds: 30}}
}

func (l *fakeLink) Heartbeat(_ context.Context, hb console.Heartbeat) (console.HeartbeatReply, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.beats++
	l.last = hb
	return l.reply, l.hbErr
}

func (l *fakeLink) Poll(ctx context.Context, _ time.Duration) ([]console.Job, error) {
	if l.pollErr != nil {
		return nil, l.pollErr
	}
	select {
	case j := <-l.polls:
		return j, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (l *fakeLink) Result(_ context.Context, id, status string, meta map[string]any, body io.Reader) error {
	var b []byte
	if body != nil {
		b, _ = io.ReadAll(body)
	}
	l.results <- result{id, status, meta, b}
	return nil
}

var now = time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)

func setup(t *testing.T) (*Runner, *fakeLink, string) {
	t.Helper()
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("0123456789"), 0o600)
	_ = os.WriteFile(filepath.Join(dir, "vide.txt"), nil, 0o600)
	_ = os.Mkdir(filepath.Join(dir, "sous"), 0o755)
	pol, err := policy.Parse([]byte(`{"resources":[{"id":"docs","kind":"files","label":"Docs","root":` + quote(dir) + `},{"id":"absent","kind":"files","label":"Absent","root":` + quote(filepath.Join(dir, "nulle-part")) + `}]}`))
	if err != nil {
		t.Fatal(err)
	}
	link := newLink()
	r := &Runner{Policy: pol, Link: link, Replay: guard.NewReplay(func() time.Time { return now }, 100), Version: "9.9.9", Now: func() time.Time { return now }}
	r.init()
	return r, link, dir
}

func quote(s string) string { b, _ := json.Marshal(s); return string(b) }

var seq int

func job(kind, res, path, rng string) console.Job {
	seq++
	return console.Job{ID: "job-" + string(rune('a'+seq%26)) + time.Duration(seq).String(), Kind: kind, ResourceID: res, Path: path, Range: rng, ExpiresAt: now.Add(time.Minute).Format(time.RFC3339)}
}

func exec(t *testing.T, r *Runner, l *fakeLink, j console.Job) result {
	t.Helper()
	r.Execute(context.Background(), j)
	select {
	case res := <-l.results:
		return res
	default:
		t.Fatal("aucun résultat transmis")
		return result{}
	}
}

func TestExecuteReadsWithinPolicy(t *testing.T) {
	r, l, _ := setup(t)

	res := exec(t, r, l, job("fs.list", "docs", "", ""))
	var listing struct {
		Entries []struct{ Name, Type string }
	}
	if res.status != "ok" || json.Unmarshal(res.body, &listing) != nil || len(listing.Entries) != 3 {
		t.Fatalf("liste : %+v %s", res, res.body)
	}

	res = exec(t, r, l, job("fs.read", "docs", "notes.txt", ""))
	if res.status != "ok" || string(res.body) != "0123456789" || res.meta["size"] != int64(10) || res.meta["partial"] != false || res.meta["sniffOk"] != true {
		t.Fatalf("lecture : %+v", res)
	}
	res = exec(t, r, l, job("fs.read", "docs", "notes.txt", "bytes=2-4"))
	if string(res.body) != "234" || res.meta["partial"] != true || res.meta["start"] != int64(2) || res.meta["end"] != int64(4) {
		t.Fatalf("plage : %+v", res)
	}
	res = exec(t, r, l, job("fs.read", "docs", "vide.txt", ""))
	if res.status != "ok" || len(res.body) != 0 || res.meta["size"] != int64(0) || res.meta["end"] != -1 {
		t.Fatalf("fichier vide : %+v", res)
	}
	if r.served.Load() != 4 {
		t.Errorf("ordres servis : %d", r.served.Load())
	}
}

func TestExecuteRefusals(t *testing.T) {
	r, l, _ := setup(t)
	expired := job("fs.list", "docs", "", "")
	expired.ExpiresAt = now.Add(-time.Second).Format(time.RFC3339)
	cases := map[string]struct {
		j    console.Job
		want string
	}{
		"ressource non déclarée": {job("fs.list", "etc", "", ""), guard.CodeNotFound},
		"remontée de chemin":     {job("fs.read", "docs", "../secret", ""), guard.CodeForbiddenPath},
		"chemin absolu":          {job("fs.read", "docs", "/etc/passwd", ""), guard.CodeForbiddenPath},
		"racine indisponible":    {job("fs.list", "absent", "", ""), guard.CodeUnavailable},
		"fichier absent":         {job("fs.read", "docs", "nul.txt", ""), guard.CodeNotFound},
		"répertoire lu":          {job("fs.read", "docs", "sous", ""), guard.CodeNotRegular},
		"plage invalide":         {job("fs.read", "docs", "notes.txt", "bytes=50-60"), guard.CodeRange},
		"miniature d'un texte":   {job("fs.thumb", "docs", "notes.txt", ""), guard.CodeNotRegular},
		"miniature absente":      {job("fs.thumb", "docs", "nul.png", ""), guard.CodeNotFound},
		"ordre inconnu":          {job("shell.exec", "docs", "", ""), guard.CodeBadJob},
		"ordre expiré":           {expired, guard.CodeExpired},
	}
	for name, c := range cases {
		if res := exec(t, r, l, c.j); res.status != c.want || len(res.body) != 0 {
			t.Errorf("%s : %q, attendu %q", name, res.status, c.want)
		}
	}
	// Rejeu : le même ordre, même valide, n'est exécuté qu'une fois.
	ok := job("fs.list", "docs", "", "")
	if res := exec(t, r, l, ok); res.status != "ok" {
		t.Fatalf("premier passage : %+v", res)
	}
	if res := exec(t, r, l, ok); res.status != guard.CodeReplay {
		t.Errorf("rejeu : %+v", res)
	}
}

func TestExecuteThumbnail(t *testing.T) {
	r, l, dir := setup(t)
	var png bytes.Buffer
	_ = os.WriteFile(filepath.Join(dir, "p.png"), minimalPNG(&png), 0o600)
	res := exec(t, r, l, job("fs.thumb", "docs", "p.png", ""))
	if res.status != "ok" || len(res.body) < 100 || res.body[0] != 0xff {
		t.Fatalf("miniature : %+v", res)
	}
}

func TestResultFailureIsLoggedNotFatal(t *testing.T) {
	r, _, _ := setup(t)
	r.Link = &failingLink{newLink()}
	r.Execute(context.Background(), job("fs.list", "docs", "", ""))
	r.Execute(context.Background(), job("fs.list", "etc", "", ""))
	r.sem = nil // Execute initialise ce qui manque
	r.Execute(context.Background(), job("fs.list", "docs", "", ""))
}

type failingLink struct{ *fakeLink }

func (*failingLink) Result(context.Context, string, string, map[string]any, io.Reader) error {
	return errors.New("réseau coupé")
}

func TestResourcesReportAvailability(t *testing.T) {
	r, _, _ := setup(t)
	rs := r.Resources()
	if len(rs) != 2 || !rs[0].Available || rs[0].ID != "docs" || rs[1].Available || rs[1].FreeBytes != nil {
		t.Fatalf("ressources : %+v", rs)
	}
}

func TestBeatAndRenewal(t *testing.T) {
	r, l, _ := setup(t)
	beats, renewals := 0, 0
	r.OnHeartbeat = func() { beats++ }
	r.Renew = func(context.Context) error { renewals++; return errors.New("échec") }

	every, err := r.Beat(context.Background())
	if err != nil || every != 30*time.Second || beats != 1 || renewals != 0 || l.last.Proto != console.Proto || l.last.Version != "9.9.9" {
		t.Fatalf("battement : %v %v %+v", every, err, l.last)
	}
	l.reply = console.HeartbeatReply{IntervalSeconds: 1, RenewCertificate: true}
	if every, _ = r.Beat(context.Background()); every != 30*time.Second || renewals != 1 {
		t.Errorf("cadence hors bornes ramenée à 30 s, renouvellement tenté : %v %d", every, renewals)
	}
	l.reply = console.HeartbeatReply{IntervalSeconds: 60}
	if every, _ = r.Beat(context.Background()); every != time.Minute {
		t.Errorf("cadence : %v", every)
	}
	l.hbErr = console.ErrUnauthorized
	if _, err := r.Beat(context.Background()); !errors.Is(err, console.ErrUnauthorized) || beats != 3 {
		t.Errorf("refus : %v", err)
	}
}

func TestRunLoop(t *testing.T) {
	r, l, _ := setup(t)
	r.Log = nil
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- r.Run(ctx) }()

	l.polls <- []console.Job{job("fs.list", "docs", "", ""), job("fs.read", "docs", "notes.txt", "")}
	got := map[string]bool{}
	for i := 0; i < 2; i++ {
		select {
		case res := <-l.results:
			got[res.status] = true
		case <-time.After(5 * time.Second):
			t.Fatal("ordres non traités")
		}
	}
	if !got["ok"] {
		t.Errorf("résultats : %v", got)
	}
	// Le battement part dans sa propre goroutine : l'attendre avant d'annuler (sinon course sous charge).
	deadline := time.Now().Add(5 * time.Second)
	for {
		l.mu.Lock()
		beats := l.beats
		l.mu.Unlock()
		if beats > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("au moins un battement de cœur attendu")
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("l'agent doit s'arrêter à l'annulation")
	}
}

func TestRunRetriesAfterFailures(t *testing.T) {
	r, l, _ := setup(t)
	l.hbErr = errors.New("console injoignable")
	l.pollErr = console.ErrUnauthorized
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	if err := r.Run(ctx); err != nil {
		t.Fatal(err)
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.beats < 1 {
		t.Error("le battement doit être retenté")
	}
}

func TestRunStopsWhenSaturated(t *testing.T) {
	r, l, _ := setup(t)
	for i := 0; i < MaxConcurrentJobs; i++ {
		r.sem <- struct{}{}
	}
	ctx, cancel := context.WithCancel(context.Background())
	l.polls <- []console.Job{job("fs.list", "docs", "", "")}
	go func() { time.Sleep(200 * time.Millisecond); cancel() }()
	if err := r.Run(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestBackoffCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	n := 0
	if backoff(ctx, &n) || n != 1 {
		t.Error("le délai doit être interrompu par l'arrêt")
	}
}
