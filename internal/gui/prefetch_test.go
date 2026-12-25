package gui

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const prefetchList = "https://cdn.example.com/v/index.m3u8"

func vod(n int) string {
	b := "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n"
	for i := range n {
		b += "#EXTINF:10.0,\nseg" + string(rune('a'+i)) + ".ts\n"
	}
	return b + "#EXT-X-ENDLIST\n"
}

type fakeCDN struct {
	mu    sync.Mutex
	calls map[string]int
	down  atomic.Bool
	gate  chan struct{} // when set, downloads wait for it
}

func (c *fakeCDN) fetch(ctx context.Context, raw, _ string) ([]byte, string, error) {
	c.mu.Lock()
	c.calls[raw]++
	c.mu.Unlock()
	if c.gate != nil {
		select {
		case <-c.gate:
		case <-ctx.Done():
			return nil, "", ctx.Err()
		}
	}
	if c.down.Load() {
		return nil, "", errors.New("offline")
	}
	return []byte(strings.Repeat("x", 100)), "video/mp2t", nil
}

func (c *fakeCDN) count(raw string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.calls[raw]
}

func newTestPrefetcher(limit int64) (*prefetcher, *fakeCDN) {
	cdn := &fakeCDN{calls: map[string]int{}}
	p := newPrefetcher(cdn.fetch, func() int64 { return limit })
	p.remember(prefetchList, vod(6))
	return p, cdn
}

func waitStatus(t *testing.T, p *prefetcher, ok func(prefetchStatus) bool) prefetchStatus {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		st := p.status()
		if ok(st) {
			return st
		}
		if time.Now().After(deadline) {
			t.Fatalf("status never matched: %+v", st)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func segURL(name string) string { return "https://cdn.example.com/v/" + name }

func TestParseSegmentsByteRangesAndLive(t *testing.T) {
	base, _ := url.Parse(prefetchList)
	body := "#EXTM3U\n#EXT-X-MAP:URI=\"a.mp4\",BYTERANGE=\"50@0\"\n#EXTINF:4,\n#EXT-X-BYTERANGE:100@50\na.mp4\n#EXTINF:4,\n#EXT-X-BYTERANGE:10\na.mp4\n#EXT-X-ENDLIST\n"
	segs := parseSegments(body, base, 0)
	var got []string
	for _, g := range segs {
		got = append(got, g.rng)
	}
	if want := "bytes=0-49 bytes=50-149 bytes=150-159"; strings.Join(got, " ") != want {
		t.Fatalf("ranges = %v, want %s", got, want)
	}
	if segs[2].start != 4 || segs[2].end != 8 {
		t.Fatalf("times = %v-%v", segs[2].start, segs[2].end)
	}
	if n := parseSegments("#EXTM3U\n#EXTINF:4,\nlive.ts\n", base, 0); n != nil {
		t.Fatalf("live playlist parsed: %v", n)
	}
}

func TestPrefetchReadsToTheEndAndSurvivesOffline(t *testing.T) {
	s := &Server{hlsKey: randomKey(32), settings: &settingsStore{}}
	p, cdn := newTestPrefetcher(1 << 20)
	s.prefetch = p
	defer p.stop()

	p.update([]string{prefetchList}, 25)
	st := waitStatus(t, p, func(st prefetchStatus) bool { return st.Complete })
	if st.AheadSec != 35 || st.UntilSec != 60 || st.Bytes != 500 {
		t.Fatalf("status = %+v, want 35 s ahead, up to 60, and 500 bytes", st)
	}
	if cdn.count(segURL("sega.ts")) != 0 || cdn.count(segURL("segb.ts")) != 0 {
		t.Fatal("downloaded what was already played")
	}

	cdn.down.Store(true)
	for _, name := range []string{"init.mp4", "segc.ts", "segf.ts"} {
		w := httptest.NewRecorder()
		s.handleHLSProxy(w, httptest.NewRequest(http.MethodGet, s.proxiedHLSURL(segURL(name)), nil))
		if w.Code != http.StatusOK || w.Body.Len() != 100 {
			t.Fatalf("%s offline: HTTP %d, %d bytes", name, w.Code, w.Body.Len())
		}
	}
	p.stop()
	if st := p.status(); st.Active || st.Bytes != 0 {
		t.Fatalf("after stop: %+v", st)
	}
}

func TestPrefetchPlayerJoinsTheDownloadUnderWay(t *testing.T) {
	p, cdn := newTestPrefetcher(1 << 20)
	cdn.gate = make(chan struct{})
	defer p.stop()
	p.update([]string{prefetchList}, 0)

	got := make(chan bool)
	for range 2 {
		go func() {
			_, _, ok := p.get(context.Background(), segURL("sege.ts"), "")
			got <- ok
		}()
	}
	time.Sleep(50 * time.Millisecond)
	close(cdn.gate)
	if !<-got || !<-got {
		t.Fatal("segment not delivered")
	}
	waitStatus(t, p, func(st prefetchStatus) bool { return st.Complete })
	if n := cdn.count(segURL("sege.ts")); n != 1 {
		t.Fatalf("segment downloaded %d times", n)
	}
}

func TestPrefetchStaysWithinItsLimit(t *testing.T) {
	p, cdn := newTestPrefetcher(300)
	defer p.stop()
	p.update([]string{prefetchList}, 0)
	st := waitStatus(t, p, func(st prefetchStatus) bool { return st.Capped })
	// The workers already under way may overshoot by one segment each.
	if st.Bytes > 300+100*prefetchWorkers {
		t.Fatalf("holds %d bytes", st.Bytes)
	}
	// Moving on drops what was played and makes room for what comes next.
	p.update([]string{prefetchList}, 55)
	waitStatus(t, p, func(st prefetchStatus) bool { return st.Complete })
	if cdn.count(segURL("segf.ts")) != 1 {
		t.Fatal("the last segment was not fetched")
	}
}

func TestPrefetchRejectsForeignLinksAndCanBeOff(t *testing.T) {
	s := &Server{hlsKey: randomKey(32), settings: &settingsStore{}}
	if _, ok := s.verifiedHLSTarget("/api/hls?u=" + url.QueryEscape(prefetchList) + "&s=00"); ok {
		t.Fatal("unsigned link accepted")
	}
	if raw, ok := s.verifiedHLSTarget("http://127.0.0.1:1" + s.proxiedHLSURL(prefetchList)); !ok || raw != prefetchList {
		t.Fatalf("own link refused: %q", raw)
	}
	p, _ := newTestPrefetcher(0)
	if st := p.update([]string{prefetchList}, 0); st.Active {
		t.Fatal("a zero limit still started")
	}
}

func TestPrefetchBacksOffInsteadOfSweepingTheEpisode(t *testing.T) {
	p, cdn := newTestPrefetcher(1 << 20)
	cdn.down.Store(true)
	p.remember(prefetchList, vod(20))
	defer p.stop()
	p.update([]string{prefetchList}, 0)
	time.Sleep(300 * time.Millisecond)
	cdn.mu.Lock()
	defer cdn.mu.Unlock()
	total := 0
	for _, n := range cdn.calls {
		total += n
	}
	if total > prefetchWorkers {
		t.Fatalf("%d requests to a dead CDN in the first moment", total)
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// The whole chain as the player drives it: playlist through /api/hls, then the
// read-ahead request with the rewritten link, then the network goes away.
func TestPrefetchThroughTheHandlers(t *testing.T) {
	var down atomic.Bool
	s := &Server{hlsKey: randomKey(32), hlsSem: make(chan struct{}, 6), settings: &settingsStore{}}
	s.hlsClientCached = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		if down.Load() {
			return nil, errors.New("offline")
		}
		body, ctype := strings.Repeat("v", 64), "video/mp2t"
		if strings.HasSuffix(r.URL.Path, ".m3u8") {
			body, ctype = vod(4), "application/vnd.apple.mpegurl"
		}
		return &http.Response{
			StatusCode: http.StatusOK, ContentLength: int64(len(body)),
			Header: http.Header{"Content-Type": {ctype}},
			Body:   io.NopCloser(strings.NewReader(body)), Request: r,
		}, nil
	})}
	t.Setenv("KINOWATCH_PREFETCH_MB", "16")
	s.prefetch = newPrefetcher(s.fetchSegment, s.prefetchLimit)
	defer s.prefetch.stop()

	get := func(link string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		s.handleHLSProxy(w, httptest.NewRequest(http.MethodGet, link, nil))
		return w
	}
	listLink := s.proxiedHLSURL(prefetchList)
	manifest := get(listLink).Body.String()
	var links []string
	for _, line := range strings.Split(manifest, "\n") {
		if strings.HasPrefix(line, "/api/hls?") {
			links = append(links, line)
		}
	}
	if len(links) != 4 {
		t.Fatalf("manifest links = %d\n%s", len(links), manifest)
	}

	w := httptest.NewRecorder()
	s.handlePrefetch(w, httptest.NewRequest(http.MethodPost, "/api/hls/prefetch",
		strings.NewReader(`{"playlists":["http://127.0.0.1:1`+strings.ReplaceAll(listLink, "&", "\\u0026")+`"],"position":0}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("prefetch: HTTP %d %s", w.Code, w.Body)
	}
	waitStatus(t, s.prefetch, func(st prefetchStatus) bool { return st.Complete })

	down.Store(true)
	for i, link := range links {
		if res := get(link); res.Code != http.StatusOK || res.Body.Len() != 64 {
			t.Fatalf("segment %d offline: HTTP %d, %d bytes", i, res.Code, res.Body.Len())
		}
	}
	if res := get(listLink); res.Code != http.StatusOK || !strings.Contains(res.Body.String(), "/api/hls?") {
		t.Fatalf("playlist offline: HTTP %d", res.Code)
	}
}

func TestPrefetchFollowsThePlayerAndDeletesWhatWasWatched(t *testing.T) {
	p, cdn := newTestPrefetcher(0) // the server's own budget is off, as on a TV
	audio := "https://cdn.example.com/a/index.m3u8"
	p.remember("https://cdn.example.com/master.m3u8", "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI=\"a/index.m3u8\"\n")
	p.remember(prefetchList, vod(20))
	p.remember(audio, vod(20))
	p.startFollow(1<<20, 0)
	defer p.stop()

	get := func(u string) {
		t.Helper()
		if data, _, ok := p.get(context.Background(), u, ""); !ok || len(data) != 100 {
			t.Fatalf("%s not served", u)
		}
	}
	held := func() int {
		p.mu.Lock()
		defer p.mu.Unlock()
		return len(p.entries)
	}
	get(segURL("sega.ts"))
	get("https://cdn.example.com/a/sega.ts")
	// Both playlists are read to the end.
	st := waitStatus(t, p, func(st prefetchStatus) bool { return st.Complete })
	if held() != 42 || st.Bytes != 4200 {
		t.Fatalf("held = %d, status = %+v", held(), st)
	}
	// Two minutes in, what was watched is gone; a pause changes nothing.
	get(segURL("segm.ts"))
	p.startFollow(1<<20, 0)
	if held() != 36 {
		t.Fatalf("held after watching = %d, want 36", held())
	}
	cdn.down.Store(true)
	get(segURL("segt.ts"))
}

func TestFollowReadsNoFurtherThanTheWindow(t *testing.T) {
	p, _ := newTestPrefetcher(0)
	p.remember(prefetchList, vod(20))
	p.startFollow(1<<20, 30)
	defer p.stop()
	if _, _, ok := p.get(context.Background(), segURL("sega.ts"), ""); !ok {
		t.Fatal("first segment not served")
	}
	st := waitStatus(t, p, func(st prefetchStatus) bool { return st.AheadSec >= 30 })
	time.Sleep(200 * time.Millisecond) // nothing more may follow
	if after := p.status(); after.Bytes != st.Bytes || after.Complete || st.AheadSec > 50 {
		t.Fatalf("status = %+v, then %+v", st, after)
	}
}

func TestFollowThroughTheHandlersIgnoresSubtitles(t *testing.T) {
	const master = "https://cdn.example.com/master.m3u8"
	s := &Server{hlsKey: randomKey(32), hlsSem: make(chan struct{}, 6), settings: &settingsStore{}}
	s.hlsClientCached = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		body, ctype := strings.Repeat("v", 64), "video/mp2t"
		switch {
		case strings.HasSuffix(r.URL.Path, "master.m3u8"):
			body, ctype = "#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,URI=\"s/index.m3u8\"\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv/index.m3u8\n", "application/vnd.apple.mpegurl"
		case strings.HasSuffix(r.URL.Path, ".m3u8"):
			body, ctype = vod(4), "application/vnd.apple.mpegurl"
		}
		return &http.Response{
			StatusCode: http.StatusOK, ContentLength: int64(len(body)),
			Header: http.Header{"Content-Type": {ctype}},
			Body:   io.NopCloser(strings.NewReader(body)), Request: r,
		}, nil
	})}
	t.Setenv("KINOWATCH_PREFETCH_MB", "0") // as on a TV
	t.Setenv("TMPDIR", t.TempDir())
	t.Setenv("TMP", t.TempDir())
	s.prefetch = newPrefetcher(s.fetchSegment, s.prefetchLimit)
	defer s.prefetch.stop()

	links := func(link string) []string {
		w := httptest.NewRecorder()
		s.handleHLSProxy(w, httptest.NewRequest(http.MethodGet, link, nil))
		var out []string
		for _, line := range strings.Split(w.Body.String(), "\n") {
			if i := strings.Index(line, "/api/hls?"); i >= 0 {
				out = append(out, strings.TrimSuffix(line[i:], `"`))
			}
		}
		return out
	}
	lists := links(s.proxiedHLSURL(master))
	if len(lists) != 2 {
		t.Fatalf("master links = %v", lists)
	}
	subs, video := links(lists[0]), links(lists[1])

	w := httptest.NewRecorder()
	s.handlePrefetch(w, httptest.NewRequest(http.MethodPost, "/api/hls/prefetch",
		strings.NewReader(`{"follow":true,"limitMb":16}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("follow: HTTP %d %s", w.Code, w.Body)
	}
	links(video[1]) // [0] is the init segment
	waitStatus(t, s.prefetch, func(st prefetchStatus) bool { return st.Complete })
	held := s.prefetch.status().Bytes
	links(subs[1])
	// A preview frame reads another list, marked passive all the way down.
	for _, l := range links("/api/hls?p=1&" + strings.TrimPrefix(s.proxiedHLSURL("https://cdn.example.com/low/index.m3u8"), "/api/hls?")) {
		if !strings.Contains(l, "p=1") {
			t.Fatalf("child link lost the passive mark: %s", l)
		}
		links(l)
	}
	s.prefetch.mu.Lock()
	followed := strings.Join(s.prefetch.lists, ",")
	s.prefetch.mu.Unlock()
	if st := s.prefetch.status(); st.Bytes != held || !st.Complete || followed != "https://cdn.example.com/v/index.m3u8" {
		t.Fatalf("a subtitle request disturbed the video read-ahead: %d -> %+v", held, st)
	}
}
