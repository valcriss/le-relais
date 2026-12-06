// Package runner exécute la boucle de l'agent : battement de cœur, réception des ordres et exécution des seules
// opérations de lecture autorisées par la politique locale (liste, lecture, miniature).
package runner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	"github.com/valcriss/le-relais/apps/agent/internal/console"
	"github.com/valcriss/le-relais/apps/agent/internal/guard"
	"github.com/valcriss/le-relais/apps/agent/internal/ops"
	"github.com/valcriss/le-relais/apps/agent/internal/policy"
	"github.com/valcriss/le-relais/apps/agent/internal/safefs"
	"github.com/valcriss/le-relais/apps/agent/internal/sysinfo"
)

// Link est la partie du client de la console utilisée par l'agent (remplaçable en test).
type Link interface {
	Heartbeat(ctx context.Context, hb console.Heartbeat) (console.HeartbeatReply, error)
	Poll(ctx context.Context, wait time.Duration) ([]console.Job, error)
	Result(ctx context.Context, jobID, status string, meta map[string]any, body io.Reader) error
}

// Runner porte l'état d'exécution de l'agent.
type Runner struct {
	Policy  *policy.Policy
	Link    Link
	Replay  *guard.Replay
	Log     *slog.Logger
	Version string
	// OnHeartbeat est appelé après chaque battement accepté (témoin de santé du conteneur).
	OnHeartbeat func()
	// Renew renouvelle le certificat quand la console le demande.
	Renew func(ctx context.Context) error
	// Now est l'horloge (injectable).
	Now func() time.Time
	// Stage est le répertoire de travail des opérations de sauvegarde (vide : ces opérations sont refusées).
	Stage ops.Stage

	started time.Time
	served  atomic.Int64
	sem     chan struct{}
}

// MaxConcurrentJobs borne les ordres exécutés simultanément.
const MaxConcurrentJobs = 8

// PollWait est la durée d'attente d'un long-polling.
const PollWait = 25 * time.Second

func (r *Runner) init() {
	if r.Now == nil {
		r.Now = time.Now
	}
	if r.Log == nil {
		r.Log = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	r.started = r.Now()
	r.sem = make(chan struct{}, MaxConcurrentJobs)
}

// Resources décrit les ressources locales (disponibilité et espace libre mesurés au moment de l'appel).
func (r *Runner) Resources() []console.HeartbeatResource {
	out := make([]console.HeartbeatResource, 0, len(r.Policy.Resources))
	for _, res := range r.Policy.Resources {
		st, err := os.Stat(res.Root)
		ok := err == nil && st.IsDir()
		hr := console.HeartbeatResource{ID: res.ID, Kind: res.Kind, Label: res.Label, Available: ok}
		if ok {
			hr.FreeBytes = sysinfo.FreeBytes(res.Root)
		}
		out = append(out, hr)
	}
	for _, c := range r.Policy.Commands {
		st, err := os.Stat(c.Argv[0])
		out = append(out, console.HeartbeatResource{
			ID: c.ID, Kind: "command", Label: c.Label, Disruptive: c.Disruptive,
			Available: err == nil && st.Mode().IsRegular(),
		})
	}
	return out
}

func (r *Runner) heartbeat() console.Heartbeat {
	return console.Heartbeat{
		Version: r.Version,
		Proto:   console.Proto,
		Health: map[string]any{
			"os":            runtime.GOOS,
			"arch":          runtime.GOARCH,
			"uptimeSeconds": int64(r.Now().Sub(r.started).Seconds()),
			"jobsServed":    r.served.Load(),
		},
		Resources: r.Resources(),
	}
}

// Beat envoie un battement de cœur et retourne la cadence demandée par la console.
func (r *Runner) Beat(ctx context.Context) (time.Duration, error) {
	reply, err := r.Link.Heartbeat(ctx, r.heartbeat())
	if err != nil {
		return 0, err
	}
	if r.OnHeartbeat != nil {
		r.OnHeartbeat()
	}
	if reply.RenewCertificate && r.Renew != nil {
		if err := r.Renew(ctx); err != nil {
			r.Log.Warn("renouvellement du certificat impossible", "err", err)
		}
	}
	every := time.Duration(reply.IntervalSeconds) * time.Second
	if every < 5*time.Second || every > 5*time.Minute {
		every = 30 * time.Second
	}
	return every, nil
}

// backoff attend avec un délai croissant (1 s à 30 s), interrompu par l'arrêt de l'agent.
func backoff(ctx context.Context, n *int) bool {
	d := time.Second << min(*n, 5)
	*n++
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}

// Run boucle jusqu'à l'annulation du contexte ; les pannes de réseau sont retentées sans fin (reconnexion).
func (r *Runner) Run(ctx context.Context) error {
	r.init()
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		fails := 0
		for ctx.Err() == nil {
			every, err := r.Beat(ctx)
			if err != nil {
				r.Log.Warn("battement de cœur refusé", "err", err)
				if !backoff(ctx, &fails) {
					return
				}
				continue
			}
			fails = 0
			select {
			case <-ctx.Done():
				return
			case <-time.After(every):
			}
		}
	}()
	fails := 0
	for ctx.Err() == nil {
		jobs, err := r.Link.Poll(ctx, PollWait)
		if err != nil {
			if ctx.Err() != nil {
				break
			}
			if errors.Is(err, console.ErrUnauthorized) && fails >= 2 {
				// Un refus isolé peut suivre un renouvellement de certificat ; répété, l'agent est révoqué ou expiré.
				r.Log.Error("certificat refusé : agent révoqué ou certificat expiré")
			}
			r.Log.Warn("attente d'ordres interrompue", "err", err)
			if !backoff(ctx, &fails) {
				break
			}
			continue
		}
		fails = 0
		for _, j := range jobs {
			select {
			case r.sem <- struct{}{}:
			case <-ctx.Done():
				wg.Wait()
				return nil
			}
			wg.Add(1)
			go func() {
				defer wg.Done()
				defer func() { <-r.sem }()
				r.Execute(ctx, j)
			}()
		}
	}
	wg.Wait()
	return nil
}

// Execute traite un ordre et renvoie son résultat (succès diffusé, ou code d'erreur stable sans détail local).
func (r *Runner) Execute(ctx context.Context, j console.Job) {
	if r.sem == nil {
		r.init()
	}
	rctx, cancel := context.WithTimeout(ctx, resultTimeoutFor(j.Kind))
	defer cancel()
	meta, body, closer, err := r.handle(ctx, j)
	if closer != nil {
		defer closer()
	}
	if err != nil {
		code := guard.CodeOf(err)
		r.Log.Info("ordre refusé", "job", j.ID, "kind", j.Kind, "code", code)
		if e := r.Link.Result(rctx, j.ID, code, nil, nil); e != nil {
			r.Log.Warn("résultat non transmis", "job", j.ID, "err", e)
		}
		return
	}
	r.served.Add(1)
	if e := r.Link.Result(rctx, j.ID, "ok", meta, body); e != nil {
		r.Log.Warn("résultat non transmis", "job", j.ID, "err", e)
	}
}

// handle valide l'ordre (rejeu, ressource déclarée, chemin relatif) puis l'exécute.
func (r *Runner) handle(ctx context.Context, j console.Job) (meta map[string]any, body io.Reader, closer func(), err error) {
	if err = r.Replay.Admit(j.ID, j.ExpiresAt); err != nil {
		return
	}
	if opKinds[j.Kind] {
		return r.handleOp(ctx, j)
	}
	res, ok := r.Policy.Find(j.ResourceID)
	// Lecture seule : répertoires « files » et dépôts « archives » (téléchargement d'une archive) ; miniatures : images seulement.
	if !ok || (res.Kind == policy.KindArchives && j.Kind == "fs.thumb") {
		err = guard.Fail(guard.CodeNotFound)
		return
	}
	rel, err := guard.RelPath(j.Path)
	if err != nil {
		return
	}
	root, err := safefs.Open(res.Root)
	if err != nil {
		return
	}
	closeRoot := func() { root.Close() }
	closer = closeRoot
	switch j.Kind {
	case "fs.list":
		var l *safefs.Listing
		if l, err = root.List(rel); err != nil {
			return
		}
		raw, _ := json.Marshal(l)
		return map[string]any{}, bytes.NewReader(raw), closer, nil
	case "fs.read":
		var f *safefs.File
		if f, err = root.OpenFile(rel); err != nil {
			return
		}
		closer = func() { f.Close(); closeRoot() }
		rng, partial, e := guard.ParseRange(j.Range, f.Size)
		if e != nil {
			err = e
			return
		}
		meta = map[string]any{
			"size": f.Size, "start": rng.Start, "end": rng.End, "partial": partial,
			"sniffOk": safefs.SniffOK(f.Name, f.Head()),
		}
		if f.Size == 0 {
			meta["end"] = -1
			return meta, bytes.NewReader(nil), closer, nil
		}
		return meta, f.Reader(rng), closer, nil
	case "fs.thumb":
		var f *safefs.File
		if f, err = root.OpenFile(rel); err != nil {
			return
		}
		closer = func() { f.Close(); closeRoot() }
		var jpg []byte
		if jpg, err = f.Thumbnail(); err != nil {
			return
		}
		return map[string]any{}, bytes.NewReader(jpg), closer, nil
	default:
		err = guard.Fail(guard.CodeBadJob)
		return
	}
}
