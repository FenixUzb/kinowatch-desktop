package gui

// Whole-episode read-ahead for the in-app player.
//
// The browser can hold only a minute or two of 4K video, so the rest of the
// episode is kept here, in RAM: the player names the playlists it is playing,
// their segments are downloaded a few at a time, and /api/hls serves them from
// memory. Once that is done the episode finishes even with the network gone.

import (
	"context"
	"crypto/hmac"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// Fewer than the proxy's fetch slots, so the player always finds one free.
	prefetchWorkers = 3
	// A session nobody has asked about for this long belongs to a closed tab.
	prefetchIdle        = 5 * time.Minute
	prefetchSegTimeout  = 90 * time.Second
	prefetchMaxSegment  = 512 << 20
	prefetchPlaylistMax = 32
	// Played segments this close behind the position are kept for rewinding.
	prefetchKeepBehind = 30.0
)

type prefetchSeg struct {
	url, rng   string
	list       int
	start, end float64
	// Init segments and keys are needed wherever playback is.
	always bool
}

func (g prefetchSeg) key() string { return g.url + "|" + g.rng }

type prefetchEntry struct {
	done  chan struct{} // closed once data or failed is set
	data  []byte
	ctype string
	ready bool
}

type prefetchStatus struct {
	Active     bool    `json:"active"`
	AheadSec   float64 `json:"aheadSec"`
	Bytes      int64   `json:"bytes"`
	LimitBytes int64   `json:"limitBytes"`
	Complete   bool    `json:"complete"`
	Capped     bool    `json:"capped"`
}

type prefetcher struct {
	fetch func(ctx context.Context, rawURL, rng string) ([]byte, string, error)
	limit func() int64

	mu        sync.Mutex
	playlists map[string]string // upstream URL → body, as the player was given it
	order     []string

	lists   []string
	segs    []prefetchSeg // in playing order, the lists interleaved by time
	wanted  map[string]prefetchSeg
	entries map[string]*prefetchEntry
	used    int64
	pos     float64
	seen    time.Time
	// One back-off for the session: when the CDN or the network fails, the
	// workers must not walk the whole episode trying every other segment.
	fails   int
	retryAt time.Time
	ctx     context.Context
	cancel  context.CancelFunc
	wake    chan struct{}
}

func newPrefetcher(fetch func(context.Context, string, string) ([]byte, string, error), limit func() int64) *prefetcher {
	return &prefetcher{fetch: fetch, limit: limit, playlists: map[string]string{}, wake: make(chan struct{}, prefetchWorkers)}
}

// remember keeps a playlist exactly as the player received it: asking the CDN
// again could return different segment links.
func (p *prefetcher) remember(rawURL, body string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if _, ok := p.playlists[rawURL]; !ok {
		p.order = append(p.order, rawURL)
		if len(p.order) > prefetchPlaylistMax {
			delete(p.playlists, p.order[0])
			p.order = p.order[1:]
		}
	}
	p.playlists[rawURL] = body
}

func (p *prefetcher) playlist(rawURL string) (string, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	body, ok := p.playlists[rawURL]
	return body, ok
}

// update starts or continues reading ahead of pos in the given media playlists.
func (p *prefetcher) update(lists []string, pos float64) prefetchStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.limit() <= 0 {
		return prefetchStatus{}
	}
	p.pos, p.seen = pos, time.Now()
	if !slices.Equal(lists, p.lists) {
		var segs []prefetchSeg
		for i, raw := range lists {
			base, err := url.Parse(raw)
			body, ok := p.playlists[raw]
			if err != nil || !ok {
				return p.statusLocked()
			}
			segs = append(segs, parseSegments(body, base, i)...)
		}
		slices.SortStableFunc(segs, func(a, b prefetchSeg) int {
			switch {
			case a.always != b.always:
				if a.always {
					return -1
				}
				return 1
			case a.start < b.start:
				return -1
			case a.start > b.start:
				return 1
			}
			return 0
		})
		if len(segs) == 0 {
			return p.statusLocked()
		}
		p.lists, p.segs = slices.Clone(lists), segs
		p.wanted = make(map[string]prefetchSeg, len(segs))
		for _, g := range segs {
			p.wanted[g.key()] = g
		}
		// Another quality or voice track: what only the old one needed goes.
		for k, e := range p.entries {
			if _, ok := p.wanted[k]; !ok {
				p.used -= int64(len(e.data)) // zero while still downloading
				delete(p.entries, k)
			}
		}
		p.fails, p.retryAt = 0, time.Time{}
	}
	if p.cancel == nil {
		p.ctx, p.cancel = context.WithCancel(context.Background())
		if p.entries == nil {
			p.entries = map[string]*prefetchEntry{}
		}
		for range prefetchWorkers {
			go p.work(p.ctx)
		}
	}
	for range prefetchWorkers {
		select {
		case p.wake <- struct{}{}:
		default:
		}
	}
	return p.statusLocked()
}

// stop drops the session and gives the memory back.
func (p *prefetcher) stop() {
	p.mu.Lock()
	p.stopLocked()
	p.mu.Unlock()
}

func (p *prefetcher) stopLocked() {
	if p.cancel == nil {
		return
	}
	p.cancel()
	p.ctx, p.cancel = nil, nil
	p.lists, p.segs, p.wanted, p.entries, p.used = nil, nil, nil, nil, 0
	go debug.FreeOSMemory()
}

func (p *prefetcher) work(ctx context.Context) {
	for ctx.Err() == nil {
		p.mu.Lock()
		if p.ctx != ctx {
			p.mu.Unlock()
			return
		}
		if time.Since(p.seen) > prefetchIdle {
			p.stopLocked()
			p.mu.Unlock()
			return
		}
		seg, ok := p.nextLocked()
		var e *prefetchEntry
		if ok {
			e = p.reserveLocked(seg)
		}
		p.mu.Unlock()
		if ok {
			p.load(ctx, seg, e)
			continue
		}
		select {
		case <-ctx.Done():
		case <-p.wake:
		case <-time.After(time.Second):
		}
	}
}

func (p *prefetcher) nextLocked() (prefetchSeg, bool) {
	if time.Now().Before(p.retryAt) {
		return prefetchSeg{}, false
	}
	for _, g := range p.segs {
		if !g.always && g.end <= p.pos {
			continue
		}
		if _, ok := p.entries[g.key()]; ok {
			continue
		}
		if p.used >= p.limit() && !p.evictLocked() {
			return prefetchSeg{}, false
		}
		return g, true
	}
	return prefetchSeg{}, false
}

// evictLocked frees the oldest already-played segment.
func (p *prefetcher) evictLocked() bool {
	for _, g := range p.segs {
		if g.always || g.end > p.pos-prefetchKeepBehind {
			continue
		}
		if e, ok := p.entries[g.key()]; ok && e.ready {
			p.used -= int64(len(e.data))
			delete(p.entries, g.key())
			return true
		}
	}
	return false
}

func (p *prefetcher) reserveLocked(g prefetchSeg) *prefetchEntry {
	e := &prefetchEntry{done: make(chan struct{})}
	p.entries[g.key()] = e
	return e
}

func (p *prefetcher) load(ctx context.Context, g prefetchSeg, e *prefetchEntry) {
	fctx, cancel := context.WithTimeout(ctx, prefetchSegTimeout)
	data, ctype, err := p.fetch(fctx, g.url, g.rng)
	cancel()

	p.mu.Lock()
	defer p.mu.Unlock()
	defer close(e.done)
	key := g.key()
	if p.ctx != ctx || p.entries[key] != e {
		return
	}
	if err != nil {
		delete(p.entries, key)
		p.fails++
		p.retryAt = time.Now().Add(min(time.Duration(p.fails)*2*time.Second, 30*time.Second))
		return
	}
	e.data, e.ctype, e.ready = data, ctype, true
	p.used += int64(len(data))
	p.fails, p.retryAt = 0, time.Time{}
}

// get returns a segment of the current session, waiting for a download already
// under way instead of starting a second one.
func (p *prefetcher) get(ctx context.Context, rawURL, rng string) ([]byte, string, bool) {
	key := rawURL + "|" + rng
	p.mu.Lock()
	e := p.entries[key]
	if e == nil {
		g, ok := p.wanted[key]
		if !ok || p.cancel == nil {
			p.mu.Unlock()
			return nil, "", false
		}
		e = p.reserveLocked(g)
		go p.load(p.ctx, g, e)
	}
	p.mu.Unlock()
	select {
	case <-e.done:
	case <-ctx.Done():
		return nil, "", false
	}
	return e.data, e.ctype, e.ready
}

func (p *prefetcher) status() prefetchStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.statusLocked()
}

func (p *prefetcher) statusLocked() prefetchStatus {
	st := prefetchStatus{Active: p.cancel != nil, Bytes: p.used, LimitBytes: max(p.limit(), 0)}
	if !st.Active {
		return st
	}
	// How far each list is unbroken from the position; the shortest one counts.
	until := make([]float64, len(p.lists))
	broken := make([]bool, len(p.lists))
	for i := range until {
		until[i] = p.pos
	}
	st.Complete = true
	for _, g := range p.segs {
		if !g.always && g.end <= p.pos {
			continue
		}
		e := p.entries[g.key()]
		if e == nil || !e.ready {
			st.Complete, broken[g.list] = false, true
		} else if !g.always && !broken[g.list] {
			until[g.list] = g.end
		}
	}
	st.AheadSec = max(slices.Min(until)-p.pos, 0)
	st.Capped = !st.Complete && p.used >= p.limit()
	return st
}

// parseSegments lists what a finished (VOD) media playlist is made of. A live
// or master playlist yields nothing.
func parseSegments(body string, base *url.URL, list int) []prefetchSeg {
	if !strings.Contains(body, "#EXT-X-ENDLIST") {
		return nil
	}
	var (
		segs    []prefetchSeg
		at, dur float64
		size    int64
		offset  int64 = -1
		next    int64
	)
	extra := func(line string) {
		m := hlsAttrURIRe.FindStringSubmatch(line)
		if len(m) != 2 {
			return
		}
		g := prefetchSeg{url: resolveRef(base, m[1]), list: list, always: true}
		if _, v, ok := strings.Cut(line, `BYTERANGE="`); ok {
			v, _, _ = strings.Cut(v, `"`)
			if n, o, ok := parseByteRange(v); ok {
				g.rng = fmt.Sprintf("bytes=%d-%d", max(o, 0), max(o, 0)+n-1)
			}
		}
		if hlsTargetAllowed(g.url) {
			segs = append(segs, g)
		}
	}
	for _, line := range strings.Split(body, "\n") {
		line = strings.TrimSpace(line)
		switch {
		case line == "":
		case strings.HasPrefix(line, "#EXTINF:"):
			v, _, _ := strings.Cut(strings.TrimPrefix(line, "#EXTINF:"), ",")
			dur, _ = strconv.ParseFloat(v, 64)
		case strings.HasPrefix(line, "#EXT-X-BYTERANGE:"):
			size, offset, _ = parseByteRange(strings.TrimPrefix(line, "#EXT-X-BYTERANGE:"))
		case strings.HasPrefix(line, "#EXT-X-MAP:"), strings.HasPrefix(line, "#EXT-X-KEY:"):
			extra(line)
		case strings.HasPrefix(line, "#"):
		default:
			g := prefetchSeg{url: resolveRef(base, line), list: list, start: at, end: at + dur}
			if size > 0 {
				if offset < 0 {
					offset = next
				}
				g.rng = fmt.Sprintf("bytes=%d-%d", offset, offset+size-1)
				next = offset + size
			}
			at += dur
			size, offset, dur = 0, -1, 0
			if hlsTargetAllowed(g.url) {
				segs = append(segs, g)
			}
		}
	}
	return segs
}

// parseByteRange reads "length[@offset]"; offset is -1 when left out.
func parseByteRange(v string) (n, offset int64, ok bool) {
	l, o, has := strings.Cut(strings.TrimSpace(v), "@")
	n, err := strconv.ParseInt(l, 10, 64)
	if err != nil || n <= 0 {
		return 0, -1, false
	}
	offset = -1
	if has {
		if offset, err = strconv.ParseInt(o, 10, 64); err != nil || offset < 0 {
			return 0, -1, false
		}
	}
	return n, offset, true
}

// prefetchLimit is the RAM the read-ahead may hold: the RAM-buffer size from
// Settings. Off on a TV box, which has no memory to spare.
func (s *Server) prefetchLimit() int64 {
	if n, err := strconv.Atoi(os.Getenv("KINOWATCH_PREFETCH_MB")); err == nil {
		return int64(n) << 20
	}
	if runtime.GOOS == "android" {
		return 0
	}
	limit := int64(s.settings.get().RamBufferLimitMB) << 20
	// Never more than half of what the computer has to spare (counting what the
	// read-ahead already holds as spare).
	if free := freeRAM(); free > 0 && s.prefetch != nil {
		limit = min(limit, (free+s.prefetch.used)/2)
	}
	return limit
}

// fetchSegment downloads one whole segment into memory.
func (s *Server) fetchSegment(ctx context.Context, rawURL, rng string) ([]byte, string, error) {
	resp, err := s.fetchHLS(ctx, rawURL, rng)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	want := http.StatusOK
	if rng != "" {
		want = http.StatusPartialContent
	}
	if resp.StatusCode != want {
		return nil, "", fmt.Errorf("segment: HTTP %d", resp.StatusCode)
	}
	if n := resp.ContentLength; n > 0 && n <= prefetchMaxSegment {
		data := make([]byte, n)
		_, err = io.ReadFull(resp.Body, data)
		return data, resp.Header.Get("Content-Type"), err
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, prefetchMaxSegment+1))
	if err == nil && len(data) > prefetchMaxSegment {
		err = errors.New("segment too large")
	}
	return data, resp.Header.Get("Content-Type"), err
}

func writeCachedSegment(w http.ResponseWriter, data []byte, ctype, rng string) {
	if ctype != "" {
		w.Header().Set("Content-Type", ctype)
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("Cache-Control", "no-store")
	status := http.StatusOK
	if rng != "" {
		w.Header().Set("Content-Range", strings.Replace(rng, "=", " ", 1)+"/*")
		status = http.StatusPartialContent
	}
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

// verifiedHLSTarget returns the upstream URL behind a link this server issued.
func (s *Server) verifiedHLSTarget(link string) (string, bool) {
	u, err := url.Parse(link)
	if err != nil || u.Path != "/api/hls" {
		return "", false
	}
	raw, sig := u.Query().Get("u"), u.Query().Get("s")
	return raw, raw != "" && hmac.Equal([]byte(s.signHLS(raw)), []byte(sig))
}

func (s *Server) handlePrefetch(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Playlists []string `json:"playlists"`
		Position  float64  `json:"position"`
	}
	if err := decodeJSON(w, r, &in); err != nil || len(in.Playlists) == 0 || len(in.Playlists) > 2 {
		writeErr(w, http.StatusBadRequest, "bad prefetch request")
		return
	}
	lists := make([]string, 0, len(in.Playlists))
	for _, link := range in.Playlists {
		raw, ok := s.verifiedHLSTarget(link)
		if !ok {
			writeErr(w, http.StatusForbidden, "invalid stream token")
			return
		}
		lists = append(lists, raw)
	}
	writeJSON(w, http.StatusOK, s.prefetch.update(lists, max(in.Position, 0)))
}

func (s *Server) handlePrefetchStop(w http.ResponseWriter, _ *http.Request) {
	s.prefetch.stop()
	writeJSON(w, http.StatusOK, s.prefetch.status())
}
