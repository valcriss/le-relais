package ops

import (
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

// TestHelperProcess est le « programme » exécuté par les tests de commandes (ré-exécution du binaire de test).
func TestHelperProcess(t *testing.T) {
	if os.Getenv("RELAIS_HELPER") != "1" {
		return
	}
	mode := os.Getenv("HELPER_MODE")
	switch mode {
	case "dump":
		fmt.Print("CREATE TABLE t;\n")
	case "env":
		fmt.Print(strings.Join([]string{os.Getenv("SECRET_TOKEN"), os.Getenv("FIXED"), os.Getenv("RELAIS_SECRET_AGENT")}, "|"))
	case "fail":
		fmt.Fprint(os.Stderr, "erreur : mot de passe=hunter2secret refusé")
		os.Exit(3)
	case "sleep":
		time.Sleep(30 * time.Second)
	case "flood":
		buf := strings.Repeat("x", 1<<20)
		for i := 0; i < 64; i++ {
			fmt.Print(buf)
		}
	}
	os.Exit(0)
}
