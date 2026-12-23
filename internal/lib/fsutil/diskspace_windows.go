//go:build windows

package fsutil

import (
	"os"
	"path/filepath"
	"syscall"
	"unsafe"
)

// DiskUsage holds free and total bytes on the filesystem backing a directory.
type DiskUsage struct {
	Path       string `json:"path"`
	FreeBytes  uint64 `json:"freeBytes"`
	TotalBytes uint64 `json:"totalBytes"`
}

var (
	kernel32               = syscall.NewLazyDLL("kernel32.dll")
	procGetDiskFreeSpaceEx = kernel32.NewProc("GetDiskFreeSpaceExW")
)

// DiskSpace reports free and total space for the volume containing path.
// If path does not yet exist, it walks up to the nearest existing parent.
func DiskSpace(path string) (DiskUsage, error) {
	if path == "" {
		return DiskUsage{}, os.ErrInvalid
	}
	probe := filepath.Clean(path)
	for {
		if _, err := os.Stat(probe); err == nil {
			break
		}
		parent := filepath.Dir(probe)
		if parent == probe {
			break
		}
		probe = parent
	}
	ptr, err := syscall.UTF16PtrFromString(probe)
	if err != nil {
		return DiskUsage{}, err
	}
	var freeAvail, totalBytes, totalFree uint64
	r1, _, e1 := procGetDiskFreeSpaceEx.Call(
		uintptr(unsafe.Pointer(ptr)),
		uintptr(unsafe.Pointer(&freeAvail)),
		uintptr(unsafe.Pointer(&totalBytes)),
		uintptr(unsafe.Pointer(&totalFree)),
	)
	if r1 == 0 {
		return DiskUsage{}, e1
	}
	return DiskUsage{
		Path:       path,
		FreeBytes:  freeAvail,
		TotalBytes: totalBytes,
	}, nil
}
