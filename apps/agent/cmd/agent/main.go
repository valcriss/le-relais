// Commande relais-agent : agent technique de la console Le Relais (lot 6).
//
// L'agent se connecte EN SORTIE à la console (HTTPS, TLS 1.3, certificat client) et n'exécute que des lectures
// de fichiers sur les ressources déclarées par sa politique locale, et (lot 7) les opérations de sauvegarde
// préautorisées : commandes identifiées par un ID de la politique (jamais d'argument libre), empaquetage, dépôt.
// Il n'expose ni commande libre, ni SSH, ni accès Docker, ni découverte automatique de ressources.
package main

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/valcriss/le-relais/apps/agent/internal/console"
	"github.com/valcriss/le-relais/apps/agent/internal/guard"
	"github.com/valcriss/le-relais/apps/agent/internal/identity"
	"github.com/valcriss/le-relais/apps/agent/internal/ops"
	"github.com/valcriss/le-relais/apps/agent/internal/policy"
	"github.com/valcriss/le-relais/apps/agent/internal/runner"
	"github.com/valcriss/le-relais/apps/agent/internal/version"
)

const usage = "usage : relais-agent <enroll|run|healthcheck|decrypt|version> [options]"

const (
	defaultState  = "/var/lib/relais-agent"
	defaultPolicy = "/etc/relais-agent/policy.json"
	healthFile    = "health"
	healthMaxAge  = 120 * time.Second
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	os.Exit(execute(ctx, os.Args[1:], os.Getenv, os.Stdout, os.Stderr))
}

// env lit une variable d'environnement (injectable en test).
type env func(string) string

func execute(ctx context.Context, args []string, getenv env, out, errOut io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(errOut, usage)
		return 2
	}
	switch args[0] {
	case "version":
		fmt.Fprintln(out, version.String())
		return 0
	case "healthcheck":
		return healthcheck(args[1:], getenv, out, errOut)
	case "enroll":
		return enroll(ctx, args[1:], getenv, out, errOut)
	case "decrypt":
		return decrypt(args[1:], out, errOut)
	case "run":
		return run(ctx, args[1:], getenv, out, errOut)
	default:
		fmt.Fprintln(errOut, usage)
		return 2
	}
}

func orDefault(v, d string) string {
	if v != "" {
		return v
	}
	return d
}

func newFlags(name string, errOut io.Writer) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(errOut)
	return fs
}

// healthcheck : l'agent est sain si un battement de cœur a été accepté récemment (témoin écrit par `run`).
func healthcheck(args []string, getenv env, out, errOut io.Writer) int {
	fs := newFlags("healthcheck", errOut)
	state := fs.String("state", orDefault(getenv("RELAIS_AGENT_STATE_DIR"), defaultState), "répertoire d'état")
	if fs.Parse(args) != nil {
		return 2
	}
	st, err := os.Stat(filepath.Join(*state, healthFile))
	if err != nil || time.Since(st.ModTime()) > healthMaxAge {
		fmt.Fprintln(errOut, "aucun battement de cœur récent")
		return 1
	}
	fmt.Fprintln(out, "ok")
	return 0
}

// readToken lit le jeton d'enrôlement : fichier (recommandé) ou variable d'environnement, jamais en argument
// (les arguments sont visibles dans la liste des processus).
func readToken(file string, getenv env) (string, error) {
	if file != "" {
		raw, err := os.ReadFile(file)
		return strings.TrimSpace(string(raw)), err
	}
	return strings.TrimSpace(getenv("RELAIS_AGENT_TOKEN")), nil
}

func enroll(ctx context.Context, args []string, getenv env, out, errOut io.Writer) int {
	fs := newFlags("enroll", errOut)
	state := fs.String("state", orDefault(getenv("RELAIS_AGENT_STATE_DIR"), defaultState), "répertoire d'état")
	url := fs.String("console", getenv("RELAIS_AGENT_CONSOLE_URL"), "URL de l'écoute des agents de la console")
	pin := fs.String("ca-sha256", getenv("RELAIS_AGENT_CA_SHA256"), "empreinte SHA-256 de l'autorité, affichée par la console")
	tokenFile := fs.String("token-file", getenv("RELAIS_AGENT_TOKEN_FILE"), "fichier contenant le jeton d'enrôlement")
	if fs.Parse(args) != nil {
		return 2
	}
	token, err := readToken(*tokenFile, getenv)
	if err != nil || token == "" || *url == "" || *pin == "" {
		fmt.Fprintln(errOut, "console, empreinte d'autorité et jeton d'enrôlement sont requis")
		return 2
	}
	if err := doEnroll(ctx, identity.Store{Dir: *state}, *url, *pin, token); err != nil {
		fmt.Fprintln(errOut, "enrôlement impossible :", err)
		return 1
	}
	fmt.Fprintln(out, "agent enrôlé")
	return 0
}

func doEnroll(ctx context.Context, store identity.Store, url, pin, token string) error {
	key, err := identity.NewKey()
	if err != nil {
		return err
	}
	csr, err := identity.CSR(key)
	if err != nil {
		return err
	}
	rctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	res, err := console.Enroll(rctx, url, pin, token, csr, version.String())
	if err != nil {
		return err
	}
	if err := store.SaveEnrollment(identity.Meta{AgentID: res.AgentID, Console: url}, res.CAPEM); err != nil {
		return err
	}
	return store.SaveCert(res.Certificate, key)
}

// holder conserve le certificat courant (remplacé au renouvellement sans rouvrir les connexions).
type holder struct {
	mu   sync.RWMutex
	cert *tls.Certificate
}

func (h *holder) get() (*tls.Certificate, error) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.cert, nil
}

func (h *holder) set(c *tls.Certificate) {
	h.mu.Lock()
	h.cert = c
	h.mu.Unlock()
}

func run(ctx context.Context, args []string, getenv env, out, errOut io.Writer) int {
	fs := newFlags("run", errOut)
	state := fs.String("state", orDefault(getenv("RELAIS_AGENT_STATE_DIR"), defaultState), "répertoire d'état")
	policyPath := fs.String("policy", orDefault(getenv("RELAIS_AGENT_POLICY"), defaultPolicy), "fichier de politique locale")
	if fs.Parse(args) != nil {
		return 2
	}
	log := slog.New(slog.NewJSONHandler(errOut, &slog.HandlerOptions{Level: slog.LevelInfo}))
	pol, err := policy.Load(*policyPath)
	if err != nil {
		fmt.Fprintln(errOut, err)
		return 1
	}
	store := identity.Store{Dir: *state}
	if !store.Enrolled() {
		token, _ := readToken(getenv("RELAIS_AGENT_TOKEN_FILE"), getenv)
		url, pin := getenv("RELAIS_AGENT_CONSOLE_URL"), getenv("RELAIS_AGENT_CA_SHA256")
		if token == "" || url == "" || pin == "" {
			fmt.Fprintln(errOut, "agent non enrôlé : lancez « enroll » ou fournissez le jeton, l'URL et l'empreinte")
			return 1
		}
		if err := doEnroll(ctx, store, url, pin, token); err != nil {
			fmt.Fprintln(errOut, "enrôlement impossible :", err)
			return 1
		}
		log.Info("agent enrôlé")
	}
	id, err := store.Load()
	if err != nil {
		fmt.Fprintln(errOut, err)
		return 1
	}
	cur := &holder{}
	cur.set(&id.Cert)
	client, err := console.New(id.Console, id.CA, cur.get)
	if err != nil {
		fmt.Fprintln(errOut, err)
		return 1
	}
	defer client.Close()
	r := &runner.Runner{
		Policy:  pol,
		Stage:   ops.Stage{Dir: filepath.Join(*state, "staging")},
		Link:    client,
		Replay:  guard.NewReplay(time.Now, 4096),
		Log:     log,
		Version: version.String(),
		OnHeartbeat: func() {
			_ = os.WriteFile(filepath.Join(*state, healthFile), []byte(time.Now().UTC().Format(time.RFC3339)), 0o600)
		},
		Renew: func(ctx context.Context) error {
			key, err := identity.NewKey()
			if err != nil {
				return err
			}
			csr, err := identity.CSR(key)
			if err != nil {
				return err
			}
			cert, err := client.Renew(ctx, csr)
			if err != nil {
				return err
			}
			if err := store.SaveCert(cert, key); err != nil {
				return err
			}
			fresh, err := store.Load()
			if err != nil {
				return err
			}
			cur.set(&fresh.Cert)
			client.Rotate()
			log.Info("certificat renouvelé", "expire", fresh.Expires.Format(time.RFC3339))
			return nil
		},
	}
	log.Info("agent démarré", "version", version.String(), "ressources", len(pol.Resources))
	if err := r.Run(ctx); err != nil && !errors.Is(err, context.Canceled) {
		fmt.Fprintln(errOut, err)
		return 1
	}
	fmt.Fprintln(out, "agent arrêté")
	return 0
}

// decrypt déchiffre une archive RELAISENC1 hors de Le Relais : relais-agent decrypt --key-file <clé> <entrée> <sortie>.
// La clé (32 octets, base64) est lue dans un fichier, jamais en argument ; la sortie n'écrase aucun fichier existant.
func decrypt(args []string, out, errOut io.Writer) int {
	fs := newFlags("decrypt", errOut)
	keyFile := fs.String("key-file", "", "fichier contenant la clé (base64)")
	if fs.Parse(args) != nil || fs.NArg() != 2 || *keyFile == "" {
		fmt.Fprintln(errOut, "usage : relais-agent decrypt --key-file <clé> <entrée> <sortie>")
		return 2
	}
	raw, err := os.ReadFile(*keyFile)
	if err != nil {
		fmt.Fprintln(errOut, "clé illisible")
		return 1
	}
	key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil || len(key) != ops.KeySize {
		fmt.Fprintln(errOut, "clé invalide : 32 octets encodés en base64 attendus")
		return 1
	}
	in, err := os.Open(fs.Arg(0))
	if err != nil {
		fmt.Fprintln(errOut, "entrée illisible")
		return 1
	}
	defer in.Close()
	dst, err := os.OpenFile(fs.Arg(1), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		fmt.Fprintln(errOut, "sortie impossible (le fichier existe-t-il déjà ?)")
		return 1
	}
	if err := ops.Decrypt(dst, in, key); err != nil || dst.Close() != nil {
		dst.Close()
		os.Remove(fs.Arg(1))
		fmt.Fprintln(errOut, ops.ErrDecrypt)
		return 1
	}
	fmt.Fprintln(out, "archive déchiffrée")
	return 0
}
