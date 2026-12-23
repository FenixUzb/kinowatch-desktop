package hlsdownloader

import (
	"io"
	"net/http"
	"path/filepath"
	"testing"
)

func TestRamReadSeekerAndServer(t *testing.T) {
	track := newRamTrack([]byte("INIT:"), [][]byte{[]byte("hello "), []byte("world!")})
	if track.total != 17 {
		t.Fatalf("total = %d, want 17", track.total)
	}
	rs := track.reader()
	all, err := io.ReadAll(rs)
	if err != nil || string(all) != "INIT:hello world!" {
		t.Fatalf("ReadAll = %q, %v", all, err)
	}
	if _, err := rs.Seek(5, io.SeekStart); err != nil {
		t.Fatal(err)
	}
	part := make([]byte, 5)
	if _, err := io.ReadFull(rs, part); err != nil || string(part) != "hello" {
		t.Fatalf("Seek+Read = %q, %v", part, err)
	}

	srv, err := newTrackServer()
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	u := srv.addTrack("video.ts", track)
	req, _ := http.NewRequest(http.MethodGet, u, nil)
	req.Header.Set("Range", "bytes=5-10")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent {
		t.Fatalf("status = %d, want 206", resp.StatusCode)
	}
	body, _ := io.ReadAll(resp.Body)
	if string(body) != "hello " {
		t.Fatalf("range body = %q, want %q", body, "hello ")
	}
}

func TestRamBudgetEnforcesLimit(t *testing.T) {
	b := newRamBudget(100)
	if !b.tryReserve(60) {
		t.Fatal("should reserve 60")
	}
	if b.tryReserve(50) {
		t.Fatal("should reject exceeding 100")
	}
	b.release(60)
	if !b.tryReserve(100) {
		t.Fatal("should reserve 100 after release")
	}
}

func TestFileTrackReadsLikeOneFile(t *testing.T) {
	dir := t.TempDir()
	var paths []string
	for i, part := range []string{"abc", "defgh", "i"} {
		p := segmentPath(dir, Segment{Index: i})
		if err := writeSegmentFile(p, []byte(part)); err != nil {
			t.Fatal(err)
		}
		paths = append(paths, p)
	}
	track, err := newFileTrack(paths)
	if err != nil {
		t.Fatal(err)
	}
	r := track.reader()
	defer r.Close()
	if all, err := io.ReadAll(r); err != nil || string(all) != "abcdefghi" {
		t.Fatalf("read %q, %v", all, err)
	}
	if _, err := r.Seek(2, io.SeekStart); err != nil {
		t.Fatal(err)
	}
	if rest, err := io.ReadAll(r); err != nil || string(rest) != "cdefghi" {
		t.Fatalf("after seek %q, %v", rest, err)
	}
	if _, err := newFileTrack([]string{filepath.Join(dir, "missing.ts")}); err == nil {
		t.Fatal("a missing segment must be an error")
	}
}
