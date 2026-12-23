package gui

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/services/kinopubapi"
)

// ---------------------------------------------------------------------------
// Skip Intro / Outro engine (asks four public databases at once)
// ---------------------------------------------------------------------------

type skipSegment struct {
	Start  float64 `json:"start"`
	End    float64 `json:"end"`
	Source string  `json:"source"`
}

type skipResponse struct {
	Intro   *skipSegment     `json:"intro,omitempty"`
	Credits *skipSegment     `json:"credits,omitempty"`
	Sources map[string]int64 `json:"sources"`
	TotalMs int64            `json:"totalMs"`

	incomplete bool // at least one database could not be reached
}

var skipHTTPClient = &http.Client{Timeout: 3200 * time.Millisecond}

func (s *Server) handleSkipSegments(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	imdb := strings.TrimSpace(q.Get("imdb"))
	season := queryInt(r, "season", 0)
	episode := queryInt(r, "episode", 0)
	mediaID := queryInt(r, "mediaId", 0)
	duration := queryFloat(r, "duration", 0)

	if season <= 0 || episode <= 0 || (imdb == "" && mediaID <= 0) {
		writeJSON(w, http.StatusOK, skipResponse{Sources: map[string]int64{}})
		return
	}

	cacheKey := fmt.Sprintf("skip:%s:%d:%d:%d", imdb, season, episode, mediaID)
	s.writeCachedJSONFor(w, cacheKey, func() (any, time.Duration, error) {
		res := fetchSkipSegments(r.Context(), imdb, season, episode, duration, mediaID)
		if res.Intro == nil && res.Credits == nil && res.incomplete {
			// Nobody said "no segments here" for sure: ask again soon.
			return res, time.Minute, nil
		}
		return res, 6 * time.Hour, nil
	})
}

func fetchSkipSegments(ctx context.Context, imdb string, season, episode int, duration float64, mediaID int) skipResponse {
	type target struct {
		name string
		url  string
	}
	var targets []target
	if imdb != "" {
		base := fmt.Sprintf("imdb_id=%s&season=%d&episode=%d", url.QueryEscape(imdb), season, episode)
		targets = append(targets,
			target{"introdb", "https://api.introdb.app/segments?" + base},
			target{"skipdb", fmt.Sprintf("https://api.skipdb.tv/api/segments?%s%s", base, func() string {
				if duration > 0 {
					return fmt.Sprintf("&duration=%d", int64(duration*1000))
				}
				return ""
			}())},
			target{"theintrodb", "https://api.theintrodb.org/v3/media?" + base},
		)
	}
	if mediaID > 0 {
		targets = append(targets, target{"kw", fmt.Sprintf("https://kw.xlnt.ovh/index.php?media_id=%d&username=kinowatch-desktop", mediaID)})
	}

	startAll := time.Now()
	var mu sync.Mutex
	intros := map[string][2]float64{}
	credits := map[string][2]float64{}
	timings := map[string]int64{}
	incomplete := false

	var wg sync.WaitGroup
	for _, t := range targets {
		wg.Add(1)
		go func(t target) {
			defer wg.Done()
			t0 := time.Now()
			reqCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			defer cancel()
			req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, t.url, nil)
			if err != nil {
				return
			}
			req.Header.Set("Accept", "application/json")
			req.Header.Set("User-Agent", "kinowatch-desktop")
			resp, err := skipHTTPClient.Do(req)
			ms := time.Since(t0).Milliseconds()
			if err != nil {
				mu.Lock()
				timings[t.name] = -ms
				incomplete = true
				mu.Unlock()
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				mu.Lock()
				timings[t.name] = ms
				// 404 is a definite "not in this database".
				incomplete = incomplete || resp.StatusCode != http.StatusNotFound
				mu.Unlock()
				return
			}
			body, err := io.ReadAll(io.LimitReader(resp.Body, 65536))
			if err != nil {
				mu.Lock()
				incomplete = true
				mu.Unlock()
				return
			}
			in, cr := parseSkipAnswer(t.name, body, duration)
			mu.Lock()
			timings[t.name] = ms
			if in != nil {
				intros[t.name] = *in
			}
			if cr != nil {
				credits[t.name] = *cr
			}
			mu.Unlock()
		}(t)
	}
	wg.Wait()

	// Priority: kw (exact KinoPub media_id) -> introdb -> skipdb -> theintrodb
	order := []string{"kw", "introdb", "skipdb", "theintrodb"}
	out := skipResponse{
		Sources: timings,
		TotalMs: time.Since(startAll).Milliseconds(),

		incomplete: incomplete,
	}
	for _, src := range order {
		if seg, ok := intros[src]; ok && out.Intro == nil {
			out.Intro = &skipSegment{Start: seg[0], End: seg[1], Source: src}
		}
		if seg, ok := credits[src]; ok && out.Credits == nil {
			out.Credits = &skipSegment{Start: seg[0], End: seg[1], Source: src}
		}
	}
	return out
}

func validSeg(start, end float64) *[2]float64 {
	if start < 0 || end <= start || end-start < 5 {
		return nil
	}
	return &[2]float64{start, end}
}

func jsonFloat(m map[string]any, key string) (float64, bool) {
	if m == nil {
		return 0, false
	}
	v, ok := m[key]
	if !ok || v == nil {
		return 0, false
	}
	switch n := v.(type) {
	case float64:
		return n, true
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	}
	return 0, false
}

func parseSkipAnswer(source string, body []byte, duration float64) (*[2]float64, *[2]float64) {
	var obj map[string]any
	if err := json.Unmarshal(body, &obj); err != nil {
		return nil, nil
	}
	asMap := func(v any) map[string]any {
		m, _ := v.(map[string]any)
		return m
	}
	firstMap := func(v any) map[string]any {
		if m, ok := v.(map[string]any); ok {
			return m
		}
		if arr, ok := v.([]any); ok && len(arr) > 0 {
			m, _ := arr[0].(map[string]any)
			return m
		}
		return nil
	}
	parseMs := func(m map[string]any, fallbackEnd float64) *[2]float64 {
		if m == nil {
			return nil
		}
		s, okS := jsonFloat(m, "start_ms")
		if !okS {
			if _, has := m["start_ms"]; has {
				s, okS = 0, true
			}
		}
		e, okE := jsonFloat(m, "end_ms")
		if !okE && fallbackEnd > 0 {
			if _, has := m["end_ms"]; has && okS {
				return validSeg(s/1000, fallbackEnd)
			}
		}
		if !okS || !okE {
			return nil
		}
		return validSeg(s/1000, e/1000)
	}

	switch source {
	case "kw":
		inM, outM := asMap(obj["intro"]), asMap(obj["outro"])
		var in, out *[2]float64
		if s, ok1 := jsonFloat(inM, "start_time"); ok1 {
			if e, ok2 := jsonFloat(inM, "end_time"); ok2 {
				in = validSeg(s, e)
			}
		}
		if s, ok1 := jsonFloat(outM, "start_time"); ok1 {
			if e, ok2 := jsonFloat(outM, "end_time"); ok2 {
				out = validSeg(s, e)
			}
		}
		return in, out
	case "introdb":
		parseSec := func(m map[string]any) *[2]float64 {
			if s, ok1 := jsonFloat(m, "start_sec"); ok1 {
				if e, ok2 := jsonFloat(m, "end_sec"); ok2 {
					return validSeg(s, e)
				}
			}
			return parseMs(m, 0)
		}
		return parseSec(asMap(obj["intro"])), parseSec(asMap(obj["outro"]))
	case "skipdb":
		segs := asMap(obj["segments"])
		return parseMs(asMap(segs["intro"]), 0), parseMs(asMap(segs["outro"]), 0)
	default: // theintrodb
		fb := duration
		if fb <= 0 {
			fb = 86400
		}
		return parseMs(firstMap(obj["intro"]), 0), parseMs(firstMap(obj["credits"]), fb)
	}
}

// ---------------------------------------------------------------------------
// Live TV, Comments, Trailer, Vote, Watchlist, Incognito History Clear, Person
// ---------------------------------------------------------------------------

func (s *Server) handleDiscoverTV(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	s.writeCachedJSON(w, "tv:channels", 2*time.Minute, func() (any, error) {
		channels, err := client.TV(r.Context())
		if err != nil {
			return nil, err
		}
		type tvDTO struct {
			ID      string `json:"id"`
			Name    string `json:"name"`
			Current string `json:"current,omitempty"`
			Logo    string `json:"logo,omitempty"`
			PlayURL string `json:"playUrl,omitempty"`
			RawURL  string `json:"rawUrl,omitempty"`
		}
		out := make([]tvDTO, 0, len(channels))
		for _, ch := range channels {
			name := ch.Title
			if name == "" {
				name = ch.Name
			}
			logo := ch.Logos.M
			if logo == "" {
				logo = ch.Logos.S
			}
			playURL := ""
			if ch.Stream != "" && hlsTargetAllowed(ch.Stream) {
				playURL = s.proxiedHLSURL(ch.Stream)
			}
			out = append(out, tvDTO{
				ID:      ch.ID.String(),
				Name:    name,
				Current: ch.Current,
				Logo:    logo,
				PlayURL: playURL,
				RawURL:  ch.Stream,
			})
		}
		return map[string]any{"items": out}, nil
	})
}

func (s *Server) handleDiscoverComments(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	s.writeCachedJSON(w, "comments:"+id, 2*time.Minute, func() (any, error) {
		comments, err := client.Comments(r.Context(), id)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": comments}, nil
	})
}

func (s *Server) handleDiscoverTrailer(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	sid := strings.TrimSpace(r.URL.Query().Get("sid"))
	if id == "" && sid == "" {
		writeErr(w, http.StatusBadRequest, "id or sid is required")
		return
	}
	cacheKey := "trailer:" + id + ":" + sid
	s.writeCachedJSON(w, cacheKey, 15*time.Minute, func() (any, error) {
		rawURL := ""
		if id != "" {
			it, err := client.Item(r.Context(), id)
			if err != nil {
				return nil, err
			}
			if it.Trailer != nil {
				rawURL = strings.TrimSpace(it.Trailer.URL)
				if sid == "" {
					sid = it.Trailer.ID.String()
				}
			}
		}
		if rawURL == "" && sid != "" {
			if u, err := client.TrailerURL(r.Context(), sid); err == nil {
				rawURL = strings.TrimSpace(u)
			}
		}
		if rawURL == "" {
			return map[string]any{"url": "", "playUrl": ""}, nil
		}
		playURL := rawURL
		if strings.HasPrefix(rawURL, "http") && hlsTargetAllowed(rawURL) {
			playURL = s.proxiedHLSURL(rawURL)
		}
		return map[string]any{"url": rawURL, "playUrl": playURL}, nil
	})
}

func (s *Server) handleDiscoverVote(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	var body struct {
		ID   string `json:"id"`
		Like int    `json:"like"`
	}
	if err := decodeJSON(w, r, &body); err != nil || strings.TrimSpace(body.ID) == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	res, err := client.Vote(r.Context(), strings.TrimSpace(body.ID), body.Like)
	if err != nil {
		s.kpFail(w, err)
		return
	}
	s.apiCache.invalidatePrefix("item:" + strings.TrimSpace(body.ID))
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleDiscoverToggleWatchlist(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	var body struct {
		ID string `json:"id"`
	}
	if err := decodeJSON(w, r, &body); err != nil || strings.TrimSpace(body.ID) == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	id := strings.TrimSpace(body.ID)
	watching, err := client.ToggleWatchlist(r.Context(), id)
	if err != nil {
		s.kpFail(w, err)
		return
	}
	s.apiCache.invalidatePrefix("item:" + id)
	s.apiCache.invalidatePrefix("watching:")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "watching": watching})
}

func (s *Server) handleDiscoverClearHistory(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	var body struct {
		ID string `json:"id"`
	}
	if err := decodeJSON(w, r, &body); err != nil || strings.TrimSpace(body.ID) == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	id := strings.TrimSpace(body.ID)
	if err := client.ClearItemHistory(r.Context(), id); err != nil {
		s.kpFail(w, err)
		return
	}
	s.apiCache.invalidatePrefix("history:")
	s.apiCache.invalidatePrefix("watching:")
	s.apiCache.invalidatePrefix("item:" + id)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDiscoverPerson(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	role := strings.TrimSpace(r.URL.Query().Get("role"))
	if name == "" {
		writeErr(w, http.StatusBadRequest, "name is required")
		return
	}
	if role != "director" {
		role = "actor"
	}
	page := queryInt(r, "page", 1)
	s.writeCachedJSON(w, fmt.Sprintf("person:%s:%s:%d", role, strings.ToLower(name), page), 5*time.Minute, func() (any, error) {
		res, err := client.SearchPerson(r.Context(), role, name, page)
		if err != nil {
			return nil, err
		}
		return pageOf(res), nil
	})
}

// ---------------------------------------------------------------------------
// RAM cache telemetry, API mirrors, CDN Speedtest & External player launch
// ---------------------------------------------------------------------------

func (s *Server) handleRAMStats(w http.ResponseWriter, r *http.Request) {
	imgUsed, imgMax, imgN := s.imgCache.stats()
	apiUsed, apiMax, apiN := s.apiCache.stats()
	writeJSON(w, http.StatusOK, map[string]any{
		"imgUsedBytes": imgUsed,
		"imgMaxBytes":  imgMax,
		"imgEntries":   imgN,
		"apiUsedBytes": apiUsed,
		"apiMaxBytes":  apiMax,
		"apiEntries":   apiN,
		"activeMirror": kinopubapi.ActiveMirror(),
		"mirrors":      kinopubapi.Mirrors(),
	})
}

func (s *Server) handleRAMCacheClear(w http.ResponseWriter, r *http.Request) {
	s.imgCache.clear()
	s.apiCache.clear()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDeviceInfo(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	snap, err := client.DeviceSettingsSnapshot(r.Context())
	if err != nil {
		s.kpFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleDeviceServer(w http.ResponseWriter, r *http.Request) {
	client, ok := s.kpClientOrErr(w)
	if !ok {
		return
	}
	var body struct {
		LocationID string `json:"locationId"`
	}
	if err := decodeJSON(w, r, &body); err != nil || strings.TrimSpace(body.LocationID) == "" {
		writeErr(w, http.StatusBadRequest, "locationId is required")
		return
	}
	if err := client.SetDeviceServerLocation(r.Context(), strings.TrimSpace(body.LocationID)); err != nil {
		s.kpFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSpeedtestProbe(w http.ResponseWriter, r *http.Request) {
	loc := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("loc")))
	if loc == "" {
		loc = "ams"
	}
	// Only allow clean short alphanumeric CDN location codes (e.g. ams, msk, fra, usa, sgp, hkg).
	for _, ch := range loc {
		if !((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
			writeErr(w, http.StatusBadRequest, "invalid location code")
			return
		}
	}
	nodes := []string{"01", "02", "03"}
	if loc == "msk" {
		nodes = []string{"05", "06", "07"}
	}
	// Shuffle candidate nodes slightly so repeated probes spread across mirrors.
	startIdx := rand.Intn(len(nodes))

	hc, err := s.ssrfSafeHLSClient()
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}

	var resp *http.Response
	var ttfbMs int64
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		node := nodes[(startIdx+attempt)%len(nodes)]
		probeURL := fmt.Sprintf("https://speed.%s-static-%s.cdntogo.net/speedtest/garbage.php?r=%f&ckSize=10", loc, node, rand.Float64())
		reqCtx, cancel := context.WithTimeout(r.Context(), 4500*time.Millisecond)
		req, rerr := http.NewRequestWithContext(reqCtx, http.MethodGet, probeURL, nil)
		if rerr != nil {
			cancel()
			lastErr = rerr
			continue
		}
		req.Header.Set("Cache-Control", "no-store")
		t0 := time.Now()
		res, doErr := hc.Do(req)
		if doErr != nil {
			cancel()
			lastErr = doErr
			continue
		}
		if res.StatusCode != http.StatusOK {
			res.Body.Close()
			cancel()
			lastErr = fmt.Errorf("HTTP %d", res.StatusCode)
			continue
		}
		ttfbMs = time.Since(t0).Milliseconds()
		resp = res
		defer cancel()
		break
	}
	if resp == nil {
		msg := "unreachable"
		if lastErr != nil {
			msg = lastErr.Error()
		}
		writeJSON(w, http.StatusOK, map[string]any{"loc": loc, "ok": false, "error": msg})
		return
	}
	defer resp.Body.Close()
	tRead := time.Now()
	buf := make([]byte, 64*1024)
	var total int64
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		n, rerr := resp.Body.Read(buf)
		total += int64(n)
		if rerr != nil {
			break
		}
	}
	dur := time.Since(tRead).Seconds()
	mbps := 0.0
	if dur > 0.05 && total > 0 {
		mbps = (float64(total) * 8.0) / (dur * 1_000_000.0)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"loc":    loc,
		"ok":     resp.StatusCode == http.StatusOK && total > 0,
		"mbps":   mbps,
		"ttfbMs": ttfbMs,
		"bytes":  total,
	})
}

func (s *Server) handleExternalPlayer(w http.ResponseWriter, r *http.Request) {
	var body struct {
		PlayURL string `json:"playUrl"`
		Title   string `json:"title"`
		Player  string `json:"player"` // auto | mpv | vlc | mpc | potplayer
	}
	if err := decodeJSON(w, r, &body); err != nil || strings.TrimSpace(body.PlayURL) == "" {
		writeErr(w, http.StatusBadRequest, "playUrl is required")
		return
	}
	target := strings.TrimSpace(body.PlayURL)
	if strings.HasPrefix(target, "/") {
		target = "http://" + r.Host + target
	}
	name, exe := findExternalPlayer(strings.ToLower(strings.TrimSpace(body.Player)))
	if exe == "" {
		writeErr(w, http.StatusNotFound, "Внешний плеер (mpv, VLC, MPC-HC, PotPlayer) не найден в системе")
		return
	}
	var args []string
	switch name {
	case "mpv":
		if body.Title != "" {
			args = append(args, "--force-media-title="+body.Title)
		}
		args = append(args, target)
	case "vlc":
		if body.Title != "" {
			args = append(args, "--meta-title="+body.Title)
		}
		args = append(args, target)
	default:
		args = append(args, target)
	}
	if err := exec.Command(exe, args...).Start(); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "player": name})
}

func findExternalPlayer(pref string) (string, string) {
	type cand struct {
		name  string
		bins  []string
		paths []string
	}
	cands := []cand{
		{"mpv", []string{"mpv"}, []string{
			`C:\Program Files\mpv\mpv.exe`,
			`C:\mpv\mpv.exe`,
			filepath.Join(os.Getenv("LOCALAPPDATA"), `Microsoft\WinGet\Links\mpv.exe`),
		}},
		{"vlc", []string{"vlc"}, []string{
			`C:\Program Files\VideoLAN\VLC\vlc.exe`,
			`C:\Program Files (x86)\VideoLAN\VLC\vlc.exe`,
		}},
		{"mpc", []string{"mpc-hc64", "mpc-hc"}, []string{
			`C:\Program Files\MPC-HC\mpc-hc64.exe`,
			`C:\Program Files (x86)\K-Lite Codec Pack\MPC-HC64\mpc-hc64.exe`,
		}},
		{"potplayer", []string{"PotPlayerMini64"}, []string{
			`C:\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe`,
		}},
	}
	check := func(c cand) (string, string) {
		for _, b := range c.bins {
			if p, err := exec.LookPath(b); err == nil {
				return c.name, p
			}
		}
		if runtime.GOOS == "windows" {
			for _, p := range c.paths {
				if p != "" {
					if _, err := os.Stat(p); err == nil {
						return c.name, p
					}
				}
			}
		}
		return "", ""
	}
	if pref != "" && pref != "auto" {
		for _, c := range cands {
			if c.name == pref {
				return check(c)
			}
		}
	}
	for _, c := range cands {
		if name, p := check(c); p != "" {
			return name, p
		}
	}
	return "", ""
}

// ---------------------------------------------------------------------------
// High-resolution player frame screenshot capture (PNG / JPEG / WebP → disk)
// ---------------------------------------------------------------------------

func (s *Server) handleSaveScreenshot(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 48<<20)
	var body struct {
		DataURL  string `json:"dataUrl"`
		Filename string `json:"filename"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid screenshot payload")
		return
	}
	rawURL := strings.TrimSpace(body.DataURL)
	comma := strings.IndexByte(rawURL, ',')
	if comma <= 0 || !strings.HasPrefix(rawURL, "data:image/") {
		writeErr(w, http.StatusBadRequest, "expected image dataUrl")
		return
	}
	header := strings.ToLower(rawURL[:comma])
	ext := ".png"
	switch {
	case strings.Contains(header, "image/jpeg"), strings.Contains(header, "image/jpg"):
		ext = ".jpg"
	case strings.Contains(header, "image/webp"):
		ext = ".webp"
	}
	imgBytes, err := base64.StdEncoding.DecodeString(rawURL[comma+1:])
	if err != nil || len(imgBytes) == 0 {
		writeErr(w, http.StatusBadRequest, "invalid base64 image data")
		return
	}

	dir := ""
	if s.settings != nil {
		if out := strings.TrimSpace(s.settings.get().OutputPath); out != "" {
			dir = filepath.Join(out, "Screenshots")
		}
	}
	if dir == "" {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			dir = filepath.Join(home, "Pictures", "KinoWatch")
		} else {
			dir = filepath.Join(".", "Screenshots")
		}
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		writeErr(w, http.StatusInternalServerError, fmt.Sprintf("mkdir screenshots dir: %v", err))
		return
	}

	baseName := sanitizeScreenshotName(body.Filename, ext)
	stem := strings.TrimSuffix(baseName, filepath.Ext(baseName))
	finalExt := filepath.Ext(baseName)
	finalName := baseName
	fullPath := filepath.Join(dir, finalName)
	for i := 2; i <= 999; i++ {
		if _, err := os.Stat(fullPath); os.IsNotExist(err) {
			break
		}
		finalName = fmt.Sprintf("%s_%d%s", stem, i, finalExt)
		fullPath = filepath.Join(dir, finalName)
	}

	if err := os.WriteFile(fullPath, imgBytes, 0o644); err != nil {
		writeErr(w, http.StatusInternalServerError, fmt.Sprintf("save screenshot: %v", err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"path":     fullPath,
		"dir":      dir,
		"filename": finalName,
	})
}

func sanitizeScreenshotName(name, defaultExt string) string {
	clean := strings.TrimSpace(filepath.Base(strings.ReplaceAll(name, "\\", "/")))
	var b strings.Builder
	for _, r := range clean {
		switch r {
		case '<', '>', ':', '"', '/', '\\', '|', '?', '*':
			b.WriteByte('_')
		default:
			if r >= 32 {
				b.WriteRune(r)
			}
		}
	}
	out := strings.Trim(strings.TrimSpace(b.String()), ".")
	if out == "" || out == "." || out == ".." {
		out = fmt.Sprintf("kinowatch_%s%s", time.Now().Format("20060102_150405"), defaultExt)
	}
	low := strings.ToLower(out)
	if !strings.HasSuffix(low, ".png") && !strings.HasSuffix(low, ".jpg") && !strings.HasSuffix(low, ".jpeg") && !strings.HasSuffix(low, ".webp") {
		out += defaultExt
	}
	return out
}
