//go:build !linux && !windows

package sysinfo

// FreeBytes n'est pas mesuré sur cette plateforme.
func FreeBytes(string) *int64 { return nil }
