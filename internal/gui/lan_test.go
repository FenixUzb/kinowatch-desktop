package gui

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRequireLANKey(t *testing.T) {
	reached := 0
	h := requireLANKey("secret-key", http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached++ }))
	do := func(target string, cookie *http.Cookie) *http.Response {
		r := httptest.NewRequest("GET", target, nil)
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Result()
	}
	for _, target := range []string{"/", "/api/state", "/?key=wrong", "/api/state?key=secret-key"} {
		if res := do(target, nil); res.StatusCode != http.StatusUnauthorized || reached != 0 {
			t.Fatalf("%s: status %d, reached %d", target, res.StatusCode, reached)
		}
	}
	res := do("/?key=secret-key", nil)
	if res.StatusCode != http.StatusSeeOther || len(res.Cookies()) != 1 {
		t.Fatalf("key accepted with status %d, cookies %v", res.StatusCode, res.Cookies())
	}
	if do("/api/state", res.Cookies()[0]); reached != 1 {
		t.Fatal("the remembered phone was not let in")
	}
}

func TestMissingEpisodes_SkipsDeleted(t *testing.T) {
	missing, _, _ := missingEpisodes(airingItem(), Watch{Skipped: []string{"S1E2"}}, map[string]bool{"S1E1": true}, nil)
	if got := watchKeys(missing); len(got) != 1 || got[0] != "S2E1" {
		t.Fatalf("missing = %v, want only S2E1", got)
	}
}
