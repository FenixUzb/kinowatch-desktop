package hlsdownloader

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/FenixUzb/kinowatch-desktop/internal/domain"
)

// segmentServer serves one 40-segment variant and calls onSegment after each.
func segmentServer(t *testing.T, onSegment func(n int32)) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	const total = 40
	served := new(atomic.Int32)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "master.m3u8"):
			fmt.Fprint(w, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\n/m.m3u8\n")
		case strings.HasSuffix(r.URL.Path, "m.m3u8"):
			fmt.Fprint(w, "#EXTM3U\n#EXT-X-TARGETDURATION:6\n")
			for i := 0; i < total; i++ {
				fmt.Fprintf(w, "#EXTINF:6.0,\n/seg_%d.ts\n", i)
			}
			fmt.Fprint(w, "#EXT-X-ENDLIST\n")
		default:
			_, _ = w.Write([]byte(strings.Repeat("x", 1000)))
			onSegment(served.Add(1))
		}
	}))
	t.Cleanup(srv.Close)
	return srv, served
}

// Pausing with the RAM buffer on must keep what was downloaded, exactly as it
// does when downloading to disk.
func TestRamBuffer_PauseKeepsSegments(t *testing.T) {
	ctx, pause := context.WithCancel(context.Background())
	defer pause()
	srv, served := segmentServer(t, func(n int32) {
		if n == 30 {
			pause()
		}
	})
	d := newTestDownloader(t, srv.Client())
	d.ramBufferLimit = 1 << 30
	out := filepath.Join(t.TempDir(), "ep.ts")
	key := domain.EpisodeKey{Season: 1, Episode: 1}
	if _, err := d.DownloadEpisode(ctx, srv.URL+"/master.m3u8", "720p", out, key, &recordingSink{}); err == nil {
		t.Fatal("the paused download reported success")
	}
	if n := ramInUse.Load(); n != 0 {
		t.Fatalf("%d bytes still counted against the RAM limit after a pause", n)
	}
	served.Store(0)
	res, err := d.DownloadEpisode(context.Background(), srv.URL+"/master.m3u8", "720p", out, key, &recordingSink{})
	if err != nil {
		t.Fatal(err)
	}
	res.Cleanup()
	// Requests in flight at the moment of the pause are legitimately lost.
	if n := served.Load(); n > 20 {
		t.Fatalf("resume fetched %d of 40 segments again", n)
	}
}

// A failed mux must not cost the download either.
func TestRamBuffer_KeepAfterFailedMux(t *testing.T) {
	srv, served := segmentServer(t, func(int32) {})
	d := newTestDownloader(t, srv.Client())
	d.ramBufferLimit = 1 << 30
	out := filepath.Join(t.TempDir(), "ep.ts")
	key := domain.EpisodeKey{Season: 1, Episode: 1}
	res, err := d.DownloadEpisode(context.Background(), srv.URL+"/master.m3u8", "720p", out, key, &recordingSink{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(res.TempDir); !os.IsNotExist(err) {
		t.Fatalf("a buffered episode touched the disk: %v", err)
	}
	if ramInUse.Load() != 40_000 {
		t.Fatalf("RAM in use = %d, want 40000 until the mux is over", ramInUse.Load())
	}
	res.Keep()
	res.Cleanup()
	res.Cleanup()
	if n := ramInUse.Load(); n != 0 {
		t.Fatalf("RAM in use after cleanup = %d", n)
	}
	served.Store(0)
	res, err = d.DownloadEpisode(context.Background(), srv.URL+"/master.m3u8", "720p", out, key, &recordingSink{})
	if err != nil {
		t.Fatal(err)
	}
	res.Cleanup()
	if n := served.Load(); n != 0 {
		t.Fatalf("retry fetched %d segments again", n)
	}
}
