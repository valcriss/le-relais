// Commande relais-agent : agent technique (lot 6). Ce squelette n'expose aucune capacité
// d'exécution : ni commande libre, ni SSH, ni accès Docker.
package main

import (
	"fmt"
	"io"
	"os"

	"github.com/valcriss/le-relais/apps/agent/internal/version"
)

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }

func run(args []string, out, errOut io.Writer) int {
	if len(args) == 1 && args[0] == "version" {
		fmt.Fprintln(out, version.String())
		return 0
	}
	if len(args) == 1 && args[0] == "healthcheck" {
		fmt.Fprintln(out, "ok")
		return 0
	}
	fmt.Fprintln(errOut, "usage : relais-agent <version|healthcheck>")
	return 2
}
