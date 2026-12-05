//go:build windows

package sysinfo

import (
	"syscall"
	"unsafe"
)

var getDiskFreeSpaceEx = syscall.NewLazyDLL("kernel32.dll").NewProc("GetDiskFreeSpaceExW")

// FreeBytes retourne l'espace disponible pour l'utilisateur sur le volume de `dir` (nil si inconnu).
func FreeBytes(dir string) *int64 {
	p, err := syscall.UTF16PtrFromString(dir)
	if err != nil {
		return nil
	}
	var free uint64
	r, _, _ := getDiskFreeSpaceEx.Call(uintptr(unsafe.Pointer(p)), uintptr(unsafe.Pointer(&free)), 0, 0)
	if r == 0 {
		return nil
	}
	n := int64(free)
	return &n
}
