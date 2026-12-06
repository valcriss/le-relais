package runner

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"time"

	"github.com/valcriss/le-relais/apps/agent/internal/console"
	"github.com/valcriss/le-relais/apps/agent/internal/guard"
	"github.com/valcriss/le-relais/apps/agent/internal/ops"
	"github.com/valcriss/le-relais/apps/agent/internal/policy"
	"github.com/valcriss/le-relais/apps/agent/internal/safefs"
)

// Durées maximales de transmission d'un résultat : courte pour une lecture, longue pour une archive.
const (
	resultTimeout    = 10 * time.Minute
	longResultTimout = 6 * time.Hour
)

// opKinds : ordres de sauvegarde (le reste du protocole est en lecture seule).
var opKinds = map[string]bool{
	"cmd.run": true, "fs.pack": true, "pack.build": true,
	"dest.put": true, "dest.verify": true, "dest.delete": true,
	"stage.read": true, "stage.clean": true,
}

func resultTimeoutFor(kind string) time.Duration {
	if kind == "stage.read" || kind == "fs.read" {
		return longResultTimout
	}
	return resultTimeout
}

// opArgs : arguments d'un ordre de sauvegarde. Champs inconnus refusés ; aucun chemin du serveur cible.
type opArgs struct {
	Run      string          `json:"run"`
	Out      string          `json:"out"`
	Name     string          `json:"name"`
	Stage    string          `json:"stage"`
	SHA256   string          `json:"sha256"`
	Exclude  []string        `json:"exclude"`
	Entries  []ops.Entry     `json:"entries"`
	Manifest json.RawMessage `json:"manifest"`
	Key      string          `json:"key"`
}

func parseArgs(raw json.RawMessage) (opArgs, error) {
	var a opArgs
	if len(raw) == 0 {
		return a, guard.Fail(guard.CodeBadJob)
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&a); err != nil || dec.More() {
		return a, guard.Fail(guard.CodeBadJob)
	}
	return a, nil
}

func jsonBody(v any) (map[string]any, io.Reader) {
	raw, _ := json.Marshal(v)
	var meta map[string]any
	_ = json.Unmarshal(raw, &meta)
	return meta, bytes.NewReader(nil)
}

// resource retourne une ressource déclarée du type attendu.
func (r *Runner) resource(id, kind string) (policy.Resource, error) {
	res, ok := r.Policy.Find(id)
	if !ok || res.Kind != kind {
		return res, guard.Fail(guard.CodeNotFound)
	}
	return res, nil
}

func (r *Runner) handleOp(ctx context.Context, rawJob console.Job) (meta map[string]any, body io.Reader, closer func(), err error) {
	if r.Stage.Dir == "" {
		err = guard.Fail(guard.CodeUnavailable)
		return
	}
	a, err := parseArgs(rawJob.Args)
	if err != nil {
		return
	}
	min := r.Policy.MinFreeMB
	switch rawJob.Kind {
	case "cmd.run":
		cmd, ok := r.Policy.FindCommand(rawJob.ResourceID)
		if !ok {
			err = guard.Fail(guard.CodeNotFound)
			return
		}
		var res ops.CommandResult
		res, err = ops.RunCommand(ctx, cmd, r.Stage, a.Run, a.Out, min)
		if err != nil {
			return
		}
		meta, body = jsonBody(res)
	case "fs.pack":
		var res policy.Resource
		if res, err = r.resource(rawJob.ResourceID, policy.KindFiles); err != nil {
			return
		}
		var rel string
		if rel, err = guard.RelPath(rawJob.Path); err != nil {
			return
		}
		var root *safefs.Root
		if root, err = safefs.Open(res.Root); err != nil {
			return
		}
		defer root.Close()
		var out ops.PackResult
		if out, err = ops.PackFiles(root, rel, a.Exclude, r.Stage, a.Run, a.Out, min); err != nil {
			return
		}
		meta, body = jsonBody(out)
	case "pack.build":
		var key []byte
		if a.Key != "" {
			if key, err = base64.StdEncoding.DecodeString(a.Key); err != nil {
				err = guard.Fail(guard.CodeBadJob)
				return
			}
		}
		var out ops.PackResult
		if out, err = ops.BuildArchive(r.Stage, a.Run, a.Name, a.Entries, a.Manifest, key, min); err != nil {
			return
		}
		meta, body = jsonBody(out)
	case "dest.put":
		var res policy.Resource
		if res, err = r.resource(rawJob.ResourceID, policy.KindArchives); err != nil {
			return
		}
		var src string
		if src, err = r.Stage.File(a.Run, a.Stage); err != nil {
			return
		}
		var out ops.PackResult
		if out, err = ops.Put(res.Root, src, a.Name, a.SHA256, min); err != nil {
			return
		}
		meta, body = jsonBody(out)
	case "dest.verify":
		var res policy.Resource
		if res, err = r.resource(rawJob.ResourceID, policy.KindArchives); err != nil {
			return
		}
		var out ops.VerifyResult
		if out, err = ops.Verify(res.Root, a.Name, a.SHA256); err != nil {
			return
		}
		meta, body = jsonBody(out)
	case "dest.delete":
		var res policy.Resource
		if res, err = r.resource(rawJob.ResourceID, policy.KindArchives); err != nil {
			return
		}
		if err = ops.Remove(res.Root, a.Name); err != nil {
			return
		}
		meta, body = map[string]any{}, bytes.NewReader(nil)
	case "stage.read":
		var p string
		if p, err = r.Stage.File(a.Run, a.Name); err != nil {
			return
		}
		f, e := os.Open(p)
		if e != nil {
			err = guard.Fail(guard.CodeNotFound)
			return
		}
		st, e := f.Stat()
		if e != nil || !st.Mode().IsRegular() {
			f.Close()
			err = guard.Fail(guard.CodeNotRegular)
			return
		}
		closer = func() { f.Close() }
		return map[string]any{"size": st.Size()}, f, closer, nil
	case "stage.clean":
		if err = r.Stage.Clean(a.Run); err != nil {
			return
		}
		meta, body = map[string]any{}, bytes.NewReader(nil)
	default:
		err = guard.Fail(guard.CodeBadJob)
	}
	return
}
