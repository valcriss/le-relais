//go:build linux

package sysinfo

import "syscall"

// FreeBytes retourne l'espace disponible pour un utilisateur ordinaire sur le volume de `dir` (nil si inconnu).
func FreeBytes(dir string) *int64 {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return nil
	}
	n := int64(st.Bavail) * int64(st.Bsize)
	return &n
}
