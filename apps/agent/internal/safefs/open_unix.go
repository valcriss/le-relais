//go:build unix

package safefs

import "syscall"

// nonBlock empêche l'ouverture d'un tube nommé de bloquer l'agent.
const nonBlock = syscall.O_NONBLOCK
