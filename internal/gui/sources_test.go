package gui

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNormalizeExtraServers(t *testing.T) {
	got := normalizeExtraServers([]ExtraServer{
		{ID: "", Name: "  My Addon ", Type: "STREMIO", URL: "https://addon.example.com/manifest.json/", Enabled: true},
		{ID: "dup", Name: "", Type: "jellyfin", URL: "http://192.168.1.10:8096/", APIKey: " secret ", Enabled: true},
		{ID: "dup", Name: "KP", Type: "web", URL: "https://www.kinopoisk.ru/film/{kp}/", Enabled: false},
		{ID: "bad1", Name: "JS", Type: "web", URL: "javascript:alert(1)", Enabled: true},
		{ID: "bad2", Name: "BadType", Type: "ftp", URL: "https://example.com", Enabled: true},
	})
	if len(got) != 3 {
		t.Fatalf("len = %d, want 3: %+v", len(got), got)
	}
	if got[0].Type != "stremio" || got[0].Name != "My Addon" || got[0].URL != "https://addon.example.com/manifest.json" {
		t.Fatalf("got[0] = %+v", got[0])
	}
	if got[1].Name != "192.168.1.10" || got[1].APIKey != "secret" || got[1].URL != "http://192.168.1.10:8096" {
		t.Fatalf("got[1] = %+v", got[1])
	}
	if got[2].ID == got[1].ID || got[2].Type != "web" {
		t.Fatalf("duplicate ID was not deduplicated: %+v", got)
	}
}

func TestExpandWebTemplate(t *testing.T) {
	req := ResolveSourcesRequest{
		Title:         "Дюна 2",
		OriginalTitle: "Dune: Part Two",
		Year:          2024,
		ImdbID:        "tt15239678",
		KinopoiskID:   4540126,
		IsSerial:      true,
		Season:        2,
		Episode:       5,
	}
	u, err := expandWebTemplate("https://example.org/watch?kp={kp}&imdb={imdb}&n={imdb_num}&q={title}&o={original}&y={year}&s={season}&e={episode}", req)
	if err != nil {
		t.Fatalf("expandWebTemplate failed: %v", err)
	}
	for _, want := range []string{"kp=4540126", "imdb=tt15239678", "n=15239678", "y=2024", "s=2", "e=5"} {
		if !strings.Contains(u, want) {
			t.Fatalf("url %q missing %q", u, want)
		}
	}

	if _, err := expandWebTemplate("https://example.org/{kp}", ResolveSourcesRequest{Title: "NoKP"}); err == nil {
		t.Fatalf("expected error when {kp} is missing")
	}
	if _, err := expandWebTemplate("https://example.org/{imdb}", ResolveSourcesRequest{Title: "NoIMDB"}); err == nil {
		t.Fatalf("expected error when {imdb} is missing")
	}
}

func TestStremioResolveTestAndProxy(t *testing.T) {
	var addonSrv *httptest.Server
	addonSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/manifest.json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":      "test.addon",
				"name":    "Test Stremio",
				"version": "1.2.0",
				"types":   []string{"movie", "series"},
			})
		case "/stream/movie/tt0816692.json":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"streams": []map[string]any{
					{
						"name":  "1080p",
						"title": "Interstellar\nRU Dub",
						"url":   addonSrv.URL + "/hls/master.m3u8",
						"behaviorHints": map[string]any{
							"videoSize": int64(2 * 1024 * 1024 * 1024),
							"proxyHeaders": map[string]any{
								"request": map[string]string{
									"X-Custom-Token": "tok123",
								},
							},
						},
						"subtitles": []map[string]string{
							{"id": "ru", "lang": "rus", "url": addonSrv.URL + "/sub.srt"},
						},
					},
					{
						"name":        "Web",
						"title":       "External page",
						"externalUrl": "https://example.com/movie/tt0816692",
					},
				},
			})
		case "/hls/master.m3u8":
			if r.Header.Get("X-Custom-Token") != "tok123" {
				http.Error(w, "missing header", http.StatusForbidden)
				return
			}
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n"))
		case "/hls/seg0.ts":
			if r.Header.Get("X-Custom-Token") != "tok123" {
				http.Error(w, "missing header", http.StatusForbidden)
				return
			}
			w.Header().Set("Content-Type", "video/mp2t")
			_, _ = w.Write([]byte("SEGMENT-DATA"))
		case "/sub.srt":
			_, _ = w.Write([]byte("1\n00:00:01,000 --> 00:00:03,500\nПривет\n"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer addonSrv.Close()

	s := newTestServer(t)
	h := s.Handler()

	// 1. Test /api/sources/test
	testBody, _ := json.Marshal(ExtraServer{Type: "stremio", URL: addonSrv.URL + "/manifest.json"})
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8769/api/sources/test", bytes.NewReader(testBody))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("test status = %d: %s", rec.Code, rec.Body.String())
	}
	var testResp TestSourceResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &testResp); err != nil || !testResp.OK || testResp.Name != "Test Stremio" {
		t.Fatalf("unexpected test response: %+v err=%v", testResp, err)
	}

	// 2. Save server into settings and resolve.
	cfg := s.settings.get()
	cfg.ExtraServers = []ExtraServer{
		{ID: "st1", Name: "Test Stremio", Type: "stremio", URL: addonSrv.URL + "/manifest.json", Enabled: true},
		{ID: "wb1", Name: "Web Ref", Type: "web", URL: "https://example.org/kp/{kp}", Enabled: true},
	}
	if _, err := s.settings.save(cfg); err != nil {
		t.Fatalf("save settings: %v", err)
	}

	resBody, _ := json.Marshal(ResolveSourcesRequest{
		Title:       "Интерстеллар",
		Year:        2014,
		ImdbID:      "tt0816692",
		KinopoiskID: 258687,
	})
	req = httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8769/api/sources/resolve", bytes.NewReader(resBody))
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("resolve status = %d: %s", rec.Code, rec.Body.String())
	}
	var resolved ResolveSourcesResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resolved); err != nil {
		t.Fatalf("decode resolve: %v", err)
	}
	if resolved.EnabledCount != 2 || len(resolved.Results) != 2 {
		t.Fatalf("unexpected counts: %+v", resolved)
	}
	stRes := resolved.Results[0]
	if !stRes.OK || len(stRes.Streams) != 2 {
		t.Fatalf("stremio result = %+v", stRes)
	}
	stream := stRes.Streams[0]
	if stream.StreamType != "hls" || !strings.HasPrefix(stream.PlayURL, "/api/ext/stream/") {
		t.Fatalf("unexpected stream: %+v", stream)
	}
	if len(stream.Subtitles) != 1 || !strings.HasPrefix(stream.Subtitles[0].URL, "/api/ext/sub/") {
		t.Fatalf("unexpected subtitles: %+v", stream.Subtitles)
	}

	// 3. Fetch proxied HLS manifest and verify segment URL was rewritten and works.
	req = httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8769"+stream.PlayURL, nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("proxy manifest status = %d: %s", rec.Code, rec.Body.String())
	}
	manifest := rec.Body.String()
	var segURL string
	for _, line := range strings.Split(manifest, "\n") {
		if strings.HasPrefix(line, "/api/ext/stream/") {
			segURL = strings.TrimSpace(line)
			break
		}
	}
	if segURL == "" {
		t.Fatalf("rewritten manifest missing proxied segment URL:\n%s", manifest)
	}
	req = httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8769"+segURL, nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.String() != "SEGMENT-DATA" {
		t.Fatalf("segment proxy status=%d body=%q", rec.Code, rec.Body.String())
	}

	// 4. Fetch proxied subtitle and verify SRT -> WebVTT conversion.
	req = httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8769"+stream.Subtitles[0].URL, nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Body.String(), "WEBVTT") || !strings.Contains(rec.Body.String(), "Привет") {
		t.Fatalf("subtitle proxy status=%d body=%q", rec.Code, rec.Body.String())
	}

	// 5. Verify Web template result.
	if !resolved.Results[1].OK || resolved.Results[1].WebURL != "https://example.org/kp/258687" {
		t.Fatalf("web result = %+v", resolved.Results[1])
	}
}

func TestJellyfinResolveAndDirectRangeProxy(t *testing.T) {
	const apiKey = "jf-secret-key"
	jfSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Emby-Token") != apiKey {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		switch {
		case r.URL.Path == "/System/Info":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ServerName":  "Home NAS",
				"ProductName": "Jellyfin Server",
				"Version":     "10.10.3",
			})
		case r.URL.Path == "/Items" && r.URL.Query().Get("AnyProviderIdEquals") == "imdb.tt0944947":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"Items": []map[string]any{
					{"Id": "ser-1", "Name": "Game of Thrones", "Type": "Series", "ProductionYear": 2011},
				},
			})
		case r.URL.Path == "/Shows/ser-1/Episodes":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"Items": []map[string]any{
					{
						"Id":                "ep-102",
						"Name":              "The Kingsroad",
						"ParentIndexNumber": 1,
						"IndexNumber":       2,
						"MediaSources": []map[string]any{
							{
								"Id":        "ms-102",
								"Name":      "GoT.S01E02.2160p",
								"Container": "mkv",
								"Size":      int64(4 * 1024 * 1024 * 1024),
								"MediaStreams": []map[string]any{
									{"Index": 0, "Type": "Video", "Codec": "hevc", "Width": 3840, "Height": 2160},
									{"Index": 1, "Type": "Audio", "Codec": "ac3", "Channels": 6},
									{"Index": 2, "Type": "Subtitle", "Language": "rus", "DisplayTitle": "Russian", "IsTextSubtitleStream": true},
								},
							},
						},
					},
				},
			})
		case r.URL.Path == "/Videos/ep-102/stream":
			data := []byte("0123456789ABCDEF")
			w.Header().Set("Content-Type", "video/x-matroska")
			w.Header().Set("Accept-Ranges", "bytes")
			if r.Header.Get("Range") == "bytes=4-7" {
				w.Header().Set("Content-Range", "bytes 4-7/16")
				w.WriteHeader(http.StatusPartialContent)
				_, _ = w.Write(data[4:8])
				return
			}
			_, _ = w.Write(data)
		default:
			http.NotFound(w, r)
		}
	}))
	defer jfSrv.Close()

	s := newTestServer(t)
	h := s.Handler()

	// Test /api/sources/test for Jellyfin.
	testBody, _ := json.Marshal(ExtraServer{Type: "jellyfin", URL: jfSrv.URL, APIKey: apiKey})
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8769/api/sources/test", bytes.NewReader(testBody))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var testResp TestSourceResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &testResp); err != nil || !testResp.OK || testResp.Name != "Home NAS" {
		t.Fatalf("jellyfin test failed: %+v err=%v", testResp, err)
	}

	// Configure Jellyfin and resolve episode S1E2.
	cfg := s.settings.get()
	cfg.ExtraServers = []ExtraServer{
		{ID: "jf1", Name: "Home NAS", Type: "jellyfin", URL: jfSrv.URL, APIKey: apiKey, Enabled: true},
	}
	if _, err := s.settings.save(cfg); err != nil {
		t.Fatalf("save settings: %v", err)
	}

	resBody, _ := json.Marshal(ResolveSourcesRequest{
		Title:    "Игра престолов",
		ImdbID:   "tt0944947",
		IsSerial: true,
		Season:   1,
		Episode:  2,
	})
	req = httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8769/api/sources/resolve", bytes.NewReader(resBody))
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var resolved ResolveSourcesResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resolved); err != nil {
		t.Fatalf("decode resolve: %v", err)
	}
	if len(resolved.Results) != 1 || !resolved.Results[0].OK || len(resolved.Results[0].Streams) != 2 {
		t.Fatalf("unexpected jellyfin resolve: %+v", resolved)
	}
	direct := resolved.Results[0].Streams[0]
	if direct.StreamType != "direct" || !strings.Contains(direct.Details, "4K") || !strings.Contains(direct.Details, "HEVC") {
		t.Fatalf("unexpected direct stream: %+v", direct)
	}
	// Verify API key does not appear in the client-visible playUrl!
	if strings.Contains(direct.PlayURL, apiKey) {
		t.Fatalf("API key leaked into playUrl: %s", direct.PlayURL)
	}

	// Verify HTTP Range forwarding through /api/ext/stream/{token}.
	req = httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8769"+direct.PlayURL, nil)
	req.Header.Set("Range", "bytes=4-7")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent || rec.Body.String() != "4567" {
		t.Fatalf("range proxy status=%d body=%q", rec.Code, rec.Body.String())
	}
}

func TestExtStreamSSRFBlocksOtherLocalPort(t *testing.T) {
	// Ensure a server configured on 127.0.0.1:8096 cannot authorize proxying to 127.0.0.1:8769.
	allowed := extAllowedHost("http://127.0.0.1:8096")
	if !isAllowedExtTarget("http://127.0.0.1:8096/Videos/1/stream", allowed) {
		t.Fatalf("expected configured host:port to be allowed")
	}
	if isAllowedExtTarget("http://127.0.0.1:8769/api/settings", allowed) {
		t.Fatalf("expected different loopback port to be blocked")
	}
}
