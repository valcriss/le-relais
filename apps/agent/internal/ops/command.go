package ops

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/valcriss/le-relais/apps/agent/internal/guard"
	"github.com/valcriss/le-relais/apps/agent/internal/policy"
)

// CommandResult est le résultat d'une commande locale (la sortie elle-même reste dans le répertoire de travail).
type CommandResult struct {
	ExitCode   int    `json:"exitCode"`
	Bytes      int64  `json:"bytes"`
	SHA256     string `json:"sha256"`
	DurationMs int64  `json:"durationMs"`
	// Artifact : la sortie standard a été conservée dans le répertoire de travail (Output = stdout).
	Artifact bool `json:"artifact"`
	// StderrTail : fin de la sortie d'erreur, expurgée des valeurs secrètes de l'environnement de la commande.
	StderrTail string `json:"stderrTail"`
}

const stderrKeep = 1024

// tail conserve les derniers octets écrits.
type tail struct{ b []byte }

func (t *tail) Write(p []byte) (int, error) {
	t.b = append(t.b, p...)
	if len(t.b) > stderrKeep {
		t.b = t.b[len(t.b)-stderrKeep:]
	}
	return len(p), nil
}

// limited compte et empreinte la sortie, et l'interrompt au-delà de la limite.
type limited struct {
	w        io.Writer
	h        io.Writer
	n        int64
	limit    int64
	cancel   context.CancelFunc
	exceeded bool
}

var errTooLarge = errors.New("sortie trop volumineuse")

func (l *limited) Write(p []byte) (int, error) {
	if l.n+int64(len(p)) > l.limit {
		l.exceeded = true
		l.cancel() // tue la commande : elle ne doit pas continuer à produire une sortie inutile
		return 0, errTooLarge
	}
	n, err := l.w.Write(p)
	l.n += int64(n)
	_, _ = l.h.Write(p[:n])
	return n, err
}

// loadEnvFile lit un fichier local « CLE=VALEUR » (commentaires « # » et lignes vides ignorés).
func loadEnvFile(path string) (map[string]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	out := map[string]string{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok || strings.TrimSpace(k) == "" {
			return nil, errors.New("ligne invalide")
		}
		out[strings.TrimSpace(k)] = strings.Trim(strings.TrimSpace(v), `"'`)
	}
	return out, sc.Err()
}

// environment construit l'environnement MINIMAL de la commande : jamais celui de l'agent (ni jeton, ni clé).
func environment(c policy.Command) ([]string, []string, error) {
	vars := map[string]string{"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}
	if c.EnvFile != "" {
		m, err := loadEnvFile(c.EnvFile)
		if err != nil {
			return nil, nil, guard.Fail(guard.CodeUnavailable)
		}
		for k, v := range m {
			vars[k] = v
		}
	}
	for k, v := range c.Env {
		vars[k] = v
	}
	var env, secrets []string
	for k, v := range vars {
		env = append(env, k+"="+v)
		if len(v) >= 4 && k != "PATH" && k != "LANG" {
			secrets = append(secrets, v)
		}
	}
	return env, secrets, nil
}

func redact(s string, secrets []string) string {
	for _, v := range secrets {
		s = strings.ReplaceAll(s, v, "***")
	}
	return strings.ToValidUTF8(s, "?")
}

// RunCommand exécute une commande LOCALE préautorisée. Aucun shell, aucun argument fourni par la console ; la
// sortie standard (si la politique le demande) est conservée sous le nom `out` du répertoire de travail.
func RunCommand(ctx context.Context, c policy.Command, stage Stage, runID, out string, minFreeMB int) (CommandResult, error) {
	res := CommandResult{}
	dir, err := stage.RunDir(runID)
	if err != nil {
		return res, err
	}
	var outPath string
	if c.Output == "stdout" {
		if outPath, err = stage.File(runID, out); err != nil {
			return res, err
		}
	}
	if err := CheckFree(stage.Dir, minFreeMB, 0); err != nil {
		return res, err
	}
	env, secrets, err := environment(c)
	if err != nil {
		return res, err
	}
	cctx, cancel := context.WithTimeout(ctx, time.Duration(c.TimeoutSec)*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, c.Argv[0], c.Argv[1:]...)
	cmd.Dir = dir
	cmd.Env = env
	cmd.WaitDelay = 5 * time.Second
	errTail := &tail{}
	cmd.Stderr = errTail
	h := sha256.New()
	lim := &limited{w: io.Discard, h: h, limit: int64(c.MaxOutputMB) * mib, cancel: cancel}
	var file *os.File
	if outPath != "" {
		if file, err = os.OpenFile(outPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600); err != nil {
			return res, guard.Fail(guard.CodeExists)
		}
		defer file.Close()
		lim.w = file
	}
	cmd.Stdout = lim
	start := time.Now()
	runErr := cmd.Run()
	res.DurationMs = time.Since(start).Milliseconds()
	res.Bytes, res.SHA256 = lim.n, hex.EncodeToString(h.Sum(nil))
	res.Artifact = outPath != ""
	res.StderrTail = redact(string(errTail.b), secrets)
	discard := func() {
		if outPath != "" {
			file.Close()
			os.Remove(outPath)
		}
	}
	var exit *exec.ExitError
	switch {
	case runErr == nil:
	case lim.exceeded:
		discard()
		return res, guard.Fail(guard.CodeTooLarge)
	case errors.Is(cctx.Err(), context.DeadlineExceeded):
		discard()
		return res, guard.Fail(guard.CodeTimeout)
	case errors.As(runErr, &exit):
		res.ExitCode = exit.ExitCode()
		discard()
	default:
		discard()
		return res, guard.Fail(guard.CodeUnavailable)
	}
	return res, nil
}
