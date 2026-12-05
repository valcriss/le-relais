// Package version expose la version du binaire, injectée à la compilation via -ldflags.
package version

// Version est remplacée à la compilation : -ldflags "-X .../version.Version=1.2.3".
var Version = "0.0.0-dev"

// String retourne la version courante.
func String() string { return Version }
