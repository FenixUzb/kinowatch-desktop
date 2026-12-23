package gui

import (
	"compress/gzip"
	"container/list"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ramCache is a thread-safe, byte-bounded LRU cache with per-entry TTL.
// It keeps posters and kino.watch API responses in RAM so repeat views,
// tab switches and LAN phone clients are served in <1 ms with zero disk writes.
type ramCache struct {
	mu       sync.Mutex
	maxBytes int64
	used     int64
	ll       *list.List
	entries  map[string]*list.Element
}

type cacheEntry struct {
	key         string
	data        []byte
	contentType string
	expiresAt   time.Time
}

func newRAMCache(maxBytes int64) *ramCache {
	return &ramCache{
		maxBytes: maxBytes,
		ll:       list.New(),
		entries:  make(map[string]*list.Element),
	}
}

func (c *ramCache) get(key string) ([]byte, string, bool) {
	if c == nil || c.maxBytes <= 0 {
		return nil, "", false
	}
	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	el, ok := c.entries[key]
	if !ok {
		return nil, "", false
	}
	ent := el.Value.(*cacheEntry)
	if now.After(ent.expiresAt) {
		c.removeElementLocked(el)
		return nil, "", false
	}
	c.ll.MoveToFront(el)
	return ent.data, ent.contentType, true
}

func (c *ramCache) set(key string, data []byte, contentType string, ttl time.Duration) {
	if c == nil || c.maxBytes <= 0 || len(data) == 0 || ttl <= 0 {
		return
	}
	// Never let a single giant object evict the whole cache.
	if int64(len(data)) > c.maxBytes/4 {
		return
	}
	cp := make([]byte, len(data))
	copy(cp, data)
	exp := time.Now().Add(ttl)

	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.entries[key]; ok {
		ent := el.Value.(*cacheEntry)
		c.used -= int64(len(ent.data))
		ent.data = cp
		ent.contentType = contentType
		ent.expiresAt = exp
		c.used += int64(len(cp))
		c.ll.MoveToFront(el)
	} else {
		ent := &cacheEntry{key: key, data: cp, contentType: contentType, expiresAt: exp}
		el = c.ll.PushFront(ent)
		c.entries[key] = el
		c.used += int64(len(cp))
	}
	for c.used > c.maxBytes && c.ll.Len() > 0 {
		c.removeElementLocked(c.ll.Back())
	}
}

func (c *ramCache) invalidatePrefix(prefix string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, el := range c.entries {
		if strings.HasPrefix(k, prefix) {
			c.removeElementLocked(el)
		}
	}
}

func (c *ramCache) stats() (usedBytes, maxBytes int64, entries int) {
	if c == nil {
		return 0, 0, 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.used, c.maxBytes, len(c.entries)
}

func (c *ramCache) clear() {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ll.Init()
	clear(c.entries)
	c.used = 0
}

func (c *ramCache) removeElementLocked(el *list.Element) {
	if el == nil {
		return
	}
	ent := el.Value.(*cacheEntry)
	c.used -= int64(len(ent.data))
	delete(c.entries, ent.key)
	c.ll.Remove(el)
}

// writeCachedJSON serves a cached JSON payload from s.apiCache if present, or
// computes it via compute(), stores it in RAM for ttl, and writes it.
func (s *Server) writeCachedJSON(w http.ResponseWriter, key string, ttl time.Duration, compute func() (any, error)) {
	s.writeCachedJSONFor(w, key, func() (any, time.Duration, error) {
		val, err := compute()
		return val, ttl, err
	})
}

// writeCachedJSONFor is writeCachedJSON for answers that decide themselves how
// long they stay good.
func (s *Server) writeCachedJSONFor(w http.ResponseWriter, key string, compute func() (any, time.Duration, error)) {
	if s.apiCache != nil {
		if raw, ct, ok := s.apiCache.get(key); ok {
			w.Header().Set("Content-Type", ct)
			w.Header().Set("X-Cache", "HIT")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(raw)
			return
		}
	}
	val, ttl, err := compute()
	if err != nil {
		s.kpFail(w, err)
		return
	}
	raw, err := json.Marshal(val)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if s.apiCache != nil {
		s.apiCache.set(key, raw, "application/json", ttl)
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Cache", "MISS")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

// ---------------------------------------------------------------------------
// Fast gzip middleware (for JSON API + embedded SPA assets; skips SSE/media)
// ---------------------------------------------------------------------------

var gzipPool = sync.Pool{
	New: func() any {
		gw, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return gw
	},
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gw          *gzip.Writer
	wroteHeader bool
}

func (g *gzipResponseWriter) WriteHeader(code int) {
	if g.wroteHeader {
		return
	}
	g.wroteHeader = true
	g.Header().Del("Content-Length")
	g.Header().Set("Content-Encoding", "gzip")
	g.Header().Add("Vary", "Accept-Encoding")
	g.ResponseWriter.WriteHeader(code)
}

func (g *gzipResponseWriter) Write(p []byte) (int, error) {
	if !g.wroteHeader {
		g.WriteHeader(http.StatusOK)
	}
	return g.gw.Write(p)
}

func shouldGzipPath(p string) bool {
	if p == "/api/events" || p == "/api/hls" || p == "/api/img" {
		return false
	}
	if strings.HasSuffix(p, ".png") || strings.HasSuffix(p, ".jpg") || strings.HasSuffix(p, ".jpeg") || strings.HasSuffix(p, ".webp") || strings.HasSuffix(p, ".woff2") {
		return false
	}
	return true
}

func withGzip(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead || !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") || !shouldGzipPath(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		gw := gzipPool.Get().(*gzip.Writer)
		gw.Reset(w)
		grw := &gzipResponseWriter{ResponseWriter: w, gw: gw}
		defer func() {
			if grw.wroteHeader {
				_ = gw.Close()
			}
			gw.Reset(io.Discard)
			gzipPool.Put(gw)
		}()
		next.ServeHTTP(grw, r)
	})
}
