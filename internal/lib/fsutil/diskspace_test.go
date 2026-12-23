package fsutil

import "testing"

func TestDiskSpaceReturnsPositiveCapacity(t *testing.T) {
	u, err := DiskSpace(t.TempDir())
	if err != nil {
		t.Fatalf("DiskSpace: %v", err)
	}
	if u.TotalBytes == 0 {
		t.Errorf("expected positive TotalBytes, got %+v", u)
	}
}
