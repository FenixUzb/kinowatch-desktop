package gui

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestRAMCacheLRUEvictionAndTTL(t *testing.T) {
	c := newRAMCache(100) // single item cap = 25 bytes
	c.set("a", make([]byte, 20), "image/jpeg", time.Minute)
	c.set("b", make([]byte, 20), "image/jpeg", time.Minute)
	c.set("c", make([]byte, 20), "image/jpeg", time.Minute)
	c.set("d", make([]byte, 20), "image/jpeg", time.Minute)
	c.set("e", make([]byte, 20), "image/jpeg", time.Minute)
	// Touch "a" so "b" becomes LRU.
	if _, _, ok := c.get("a"); !ok {
		t.Fatalf("expected 'a' hit")
	}
	// Adding "f" exceeds 100 bytes -> evicts "b".
	c.set("f", make([]byte, 20), "image/jpeg", time.Minute)
	if _, _, ok := c.get("b"); ok {
		t.Fatalf("expected 'b' to be evicted by LRU")
	}
	if _, _, ok := c.get("a"); !ok {
		t.Fatalf("expected recently used 'a' to stay")
	}

	// Prefix invalidation
	c.set("item:42", []byte("ok"), "application/json", time.Minute)
	c.set("item:99", []byte("ok"), "application/json", time.Minute)
	c.invalidatePrefix("item:42")
	if _, _, ok := c.get("item:42"); ok {
		t.Fatalf("expected item:42 invalidated")
	}
	if _, _, ok := c.get("item:99"); !ok {
		t.Fatalf("expected item:99 retained")
	}

	// TTL expiry
	c.set("short", []byte("hi"), "text/plain", 15*time.Millisecond)
	time.Sleep(30 * time.Millisecond)
	if _, _, ok := c.get("short"); ok {
		t.Fatalf("expected expired key miss")
	}
}

func TestGzipMiddlewareCompressesJSONAndSkipsSSE(t *testing.T) {
	h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"hello":"world","repeated":"aaaaaaaaaaaaaaaaaaaa"}`))
	}))

	req := httptest.NewRequest(http.MethodGet, "/api/discover/items", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip Content-Encoding, got %q", rec.Header().Get("Content-Encoding"))
	}
	gr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	defer gr.Close()
	raw, _ := io.ReadAll(gr)
	if string(raw) != `{"hello":"world","repeated":"aaaaaaaaaaaaaaaaaaaa"}` {
		t.Fatalf("unexpected decoded body: %s", raw)
	}

	// SSE must never be gzipped
	reqSSE := httptest.NewRequest(http.MethodGet, "/api/events", nil)
	reqSSE.Header.Set("Accept-Encoding", "gzip")
	recSSE := httptest.NewRecorder()
	h.ServeHTTP(recSSE, reqSSE)
	if recSSE.Header().Get("Content-Encoding") != "" {
		t.Fatalf("expected no gzip on /api/events, got %q", recSSE.Header().Get("Content-Encoding"))
	}
}
