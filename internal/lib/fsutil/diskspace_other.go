//go:build !windows

package fsutil

import (
	"os"
	"path/filepath"
	"syscall"
)

// DiskUsage holds free and total bytes on the filesystem backing a directory.
type DiskUsage struct {
	Path       string `json:"path"`
	FreeBytes  uint64 `json:"freeBytes"`
	TotalBytes uint64 `json:"totalBytes"`
}

// DiskSpace reports free and total space for the volume containing path.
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
	var st syscall.Statfs_t
	if err := syscall.Statfs(probe, &st); err != nil {
		return DiskUsage{}, err
	}
	bsize := uint64(st.Bsize)
	return DiskUsage{
		Path:       path,
		FreeBytes:  st.Bavail * bsize,
		TotalBytes: st.Blocks * bsize,
	}, nil
}
