package gui

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/services/proxyprovider"
)

// ---------------------------------------------------------------------------
// Additional user-configured servers:
//   - Stremio Addon Protocol (manifest.json + /stream/{movie|series}/{id}.json)
//   - Jellyfin / Emby home media server (Items lookup + Direct/HLS stream)
//   - External web URL templates ({kp}, {imdb}, {imdb_num}, {title}, ...)
//
// Resolved video streams are stored server-side behind ephemeral tokens so
// API keys and custom headers never leak into frontend URLs or logs, and are
// proxied through this server so both Desktop (HTML5 / hls.js) and Android
// (ExoPlayer) play them seamlessly inside the native player.
// ---------------------------------------------------------------------------

const (
	maxExtraServers      = 50
	extStreamTTL         = 6 * time.Hour
	extStreamMaxEntries  = 500
	extResolveTimeout    = 12 * time.Second
	extTestTimeout       = 10 * time.Second
	extJSONBodyLimit     = 8 << 20
	extManifestBodyLimit = 16 << 20
	extSubBodyLimit      = 4 << 20
)

var (
	imdbIDRe        = regexp.MustCompile(`^tt\d+$`)
	digitsOnlyRe    = regexp.MustCompile(`^\d+$`)
	webPlaceholderR = regexp.MustCompile(`\{(kp|imdb|imdb_num|title|original|year|season|episode)\}`)
)

// normalizeExtraServers cleans, deduplicates and validates user-configured extra servers.
func normalizeExtraServers(in []ExtraServer) []ExtraServer {
	if len(in) == 0 {
		return nil
	}
	out := make([]ExtraServer, 0, min(len(in), maxExtraServers))
	seenID := make(map[string]bool, len(in))
	for i, raw := range in {
		if len(out) >= maxExtraServers {
			break
		}
		typ := strings.ToLower(strings.TrimSpace(raw.Type))
		if typ != "stremio" && typ != "jellyfin" && typ != "web" {
			continue
		}
		u := strings.TrimSpace(raw.URL)
		if u == "" {
			continue
		}
		parsed, ok := parseExtraServerURL(typ, u)
		if !ok {
			continue
		}
		if typ == "stremio" || typ == "jellyfin" {
			u = strings.TrimRight(u, "/")
		}
		name := strings.TrimSpace(raw.Name)
		if name == "" {
			name = parsed.Hostname()
		}
		id := strings.TrimSpace(raw.ID)
		if id == "" || seenID[id] {
			id = fmt.Sprintf("srv-%d", i+1)
			for n := i + 1; seenID[id]; n++ {
				id = fmt.Sprintf("srv-%d", n)
			}
		}
		seenID[id] = true
		out = append(out, ExtraServer{
			ID:      id,
			Name:    name,
			Type:    typ,
			URL:     u,
			APIKey:  strings.TrimSpace(raw.APIKey),
			Enabled: raw.Enabled,
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func parseExtraServerURL(typ, raw string) (*url.URL, bool) {
	probe := raw
	if typ == "web" {
		probe = webPlaceholderR.ReplaceAllString(raw, "12345")
	}
	u, err := url.Parse(probe)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return nil, false
	}
	return u, true
}

func normalizeImdbID(raw string) string {
	s := strings.TrimSpace(strings.ToLower(raw))
	if s == "" {
		return ""
	}
	if digitsOnlyRe.MatchString(s) {
		n, err := strconv.Atoi(s)
		if err != nil || n <= 0 {
			return ""
		}
		return fmt.Sprintf("tt%07d", n)
	}
	if imdbIDRe.MatchString(s) {
		return s
	}
	return ""
}

// ---------------------------------------------------------------------------
// Ephemeral stream registry (keeps upstream URLs & auth headers server-side)
// ---------------------------------------------------------------------------

type extStreamEntry struct {
	targetURL   string
	headers     map[string]string
	allowedHost string // host:port or hostname explicitly configured by the user (allows LAN/loopback)
	createdAt   time.Time
}

type extStreamStore struct {
	mu      sync.RWMutex
	entries map[string]extStreamEntry
}

func newExtStreamStore() *extStreamStore {
	return &extStreamStore{entries: make(map[string]extStreamEntry)}
}

func (st *extStreamStore) register(targetURL string, headers map[string]string, allowedHost string) string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("kinowatch: crypto/rand unavailable: " + err.Error())
	}
	tok := hex.EncodeToString(b[:])
	cp := make(map[string]string, len(headers))
	for k, v := range headers {
		cp[k] = v
	}
	now := time.Now()
	st.mu.Lock()
	defer st.mu.Unlock()
	if len(st.entries) >= extStreamMaxEntries {
		st.pruneLocked(now)
	}
	st.entries[tok] = extStreamEntry{
		targetURL:   targetURL,
		headers:     cp,
		allowedHost: strings.ToLower(strings.TrimSpace(allowedHost)),
		createdAt:   now,
	}
	return tok
}

func (st *extStreamStore) lookup(tok string) (extStreamEntry, bool) {
	st.mu.RLock()
	e, ok := st.entries[tok]
	st.mu.RUnlock()
	if !ok {
		return extStreamEntry{}, false
	}
	if time.Since(e.createdAt) > extStreamTTL {
		st.mu.Lock()
		delete(st.entries, tok)
		st.mu.Unlock()
		return extStreamEntry{}, false
	}
	return e, true
}

func (st *extStreamStore) pruneLocked(now time.Time) {
	for k, e := range st.entries {
		if now.Sub(e.createdAt) > extStreamTTL {
			delete(st.entries, k)
		}
	}
	if len(st.entries) < extStreamMaxEntries {
		return
	}
	type pair struct {
		k  string
		at time.Time
	}
	all := make([]pair, 0, len(st.entries))
	for k, e := range st.entries {
		all = append(all, pair{k, e.createdAt})
	}
	sort.Slice(all, func(i, j int) bool { return all[i].at.Before(all[j].at) })
	drop := len(all) - extStreamMaxEntries/2
	for i := 0; i < drop && i < len(all); i++ {
		delete(st.entries, all[i].k)
	}
}

// ---------------------------------------------------------------------------
// SSRF-safe HTTP client with explicit LAN opt-in for user-configured hosts
// ---------------------------------------------------------------------------

func canonicalHostPort(u *url.URL) string {
	if u == nil || u.Hostname() == "" {
		return ""
	}
	port := u.Port()
	if port == "" {
		if strings.EqualFold(u.Scheme, "https") {
			port = "443"
		} else {
			port = "80"
		}
	}
	return strings.ToLower(net.JoinHostPort(u.Hostname(), port))
}

func hostMatchesAllowed(u *url.URL, allowedHost string) bool {
	if allowedHost == "" || u == nil {
		return false
	}
	return canonicalHostPort(u) == strings.ToLower(strings.TrimSpace(allowedHost))
}

func isAllowedExtTarget(rawURL, allowedHost string) bool {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return false
	}
	if hostMatchesAllowed(u, allowedHost) {
		return true
	}
	return hlsTargetAllowed(rawURL)
}

func extAllowedHost(serverURL string) string {
	u, err := url.Parse(strings.TrimSpace(serverURL))
	if err != nil || u.Hostname() == "" {
		return ""
	}
	if isLANHost(u.Host) {
		return canonicalHostPort(u)
	}
	return ""
}

func (s *Server) buildExtHTTPClient(allowedHost string, timeout time.Duration) (*http.Client, error) {
	proxy := ""
	if s.settings != nil {
		proxy = s.settings.get().Proxy
	}
	// User-configured LAN/loopback servers (e.g. local Jellyfin) must connect directly,
	// bypassing any VPN/SOCKS proxy configured for kino.watch.
	useLAN := allowedHost != "" && isLANHost(allowedHost)
	dialFn := func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		if useLAN {
			targetHP := strings.ToLower(net.JoinHostPort(strings.Trim(host, "[]"), port))
			if targetHP == strings.ToLower(strings.TrimSpace(allowedHost)) {
				d := &net.Dialer{Timeout: 10 * time.Second}
				return d.DialContext(ctx, network, net.JoinHostPort(host, port))
			}
		}
		return ssrfSafeDial(ctx, network, addr)
	}

	var hc *http.Client
	if useLAN || strings.TrimSpace(proxy) == "" {
		hc = &http.Client{
			Timeout: timeout,
			Transport: &http.Transport{
				DialContext:           dialFn,
				ForceAttemptHTTP2:     true,
				MaxIdleConns:          16,
				IdleConnTimeout:       30 * time.Second,
				TLSHandshakeTimeout:   10 * time.Second,
				ResponseHeaderTimeout: 15 * time.Second,
			},
		}
	} else {
		prov, err := proxyprovider.New(proxy)
		if err != nil {
			return nil, err
		}
		base := prov.HTTPClient()
		cp := *base
		cp.Timeout = timeout
		if prov.ProxyURL() == nil {
			if tr, ok := base.Transport.(*http.Transport); ok {
				t := tr.Clone()
				t.DialContext = dialFn
				t.ResponseHeaderTimeout = 15 * time.Second
				cp.Transport = t
			}
		}
		hc = &cp
	}

	hc.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return fmt.Errorf("too many redirects")
		}
		if !isAllowedExtTarget(req.URL.String(), allowedHost) {
			return fmt.Errorf("refusing redirect to non-public address %s", req.URL.Host)
		}
		return nil
	}
	return hc, nil
}

// ---------------------------------------------------------------------------
// DTOs for /api/sources/resolve and /api/sources/test
// ---------------------------------------------------------------------------

// ResolveSourcesRequest describes the film or episode to look up on extra servers.
type ResolveSourcesRequest struct {
	Title         string `json:"title"`
	OriginalTitle string `json:"originalTitle,omitempty"`
	Year          int    `json:"year,omitempty"`
	ImdbID        string `json:"imdbId,omitempty"`
	KinopoiskID   int    `json:"kinopoiskId,omitempty"`
	IsSerial      bool   `json:"isSerial,omitempty"`
	Season        int    `json:"season,omitempty"`
	Episode       int    `json:"episode,omitempty"`
}

// ExtraSubtitle is a proxied WebVTT subtitle track attached to an external stream.
type ExtraSubtitle struct {
	Lang  string `json:"lang"`
	Label string `json:"label"`
	URL   string `json:"url"`
}

// ExtraStream is one playable stream or external link returned by an extra server.
type ExtraStream struct {
	ID          string          `json:"id"`
	Title       string          `json:"title"`
	Details     string          `json:"details,omitempty"`
	PlayURL     string          `json:"playUrl,omitempty"`
	StreamType  string          `json:"streamType,omitempty"` // "hls" | "direct"
	ExternalURL string          `json:"externalUrl,omitempty"`
	Subtitles   []ExtraSubtitle `json:"subtitles,omitempty"`
}

// ExtraServerResult is one configured server's answer to a lookup.
type ExtraServerResult struct {
	ServerID   string        `json:"serverId"`
	ServerName string        `json:"serverName"`
	ServerType string        `json:"serverType"`
	OK         bool          `json:"ok"`
	Error      string        `json:"error,omitempty"`
	Streams    []ExtraStream `json:"streams,omitempty"`
	WebURL     string        `json:"webUrl,omitempty"`
}

// ResolveSourcesResponse aggregates results from every enabled extra server.
type ResolveSourcesResponse struct {
	ConfiguredCount int                 `json:"configuredCount"`
	EnabledCount    int                 `json:"enabledCount"`
	Results         []ExtraServerResult `json:"results"`
}

// TestSourceResponse reports whether a server configuration is reachable and valid.
type TestSourceResponse struct {
	OK      bool   `json:"ok"`
	Name    string `json:"name,omitempty"`
	Details string `json:"details,omitempty"`
	Error   string `json:"error,omitempty"`
}

// ---------------------------------------------------------------------------
// HTTP Handlers: /api/sources/resolve & /api/sources/test
// ---------------------------------------------------------------------------

func (s *Server) handleSourcesResolve(w http.ResponseWriter, r *http.Request) {
	var req ResolveSourcesRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	req.OriginalTitle = strings.TrimSpace(req.OriginalTitle)
	req.ImdbID = normalizeImdbID(req.ImdbID)
	if req.Title == "" && req.OriginalTitle == "" && req.ImdbID == "" && req.KinopoiskID <= 0 {
		writeErr(w, http.StatusBadRequest, "title, imdbId or kinopoiskId is required")
		return
	}

	servers := s.settings.get().ExtraServers
	var enabled []ExtraServer
	for _, srv := range servers {
		if srv.Enabled {
			enabled = append(enabled, srv)
		}
	}
	results := make([]ExtraServerResult, len(enabled))
	var wg sync.WaitGroup
	for i, srv := range enabled {
		wg.Add(1)
		go func(idx int, server ExtraServer) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(r.Context(), extResolveTimeout)
			defer cancel()
			results[idx] = s.resolveExtraServer(ctx, server, req)
		}(i, srv)
	}
	wg.Wait()

	writeJSON(w, http.StatusOK, ResolveSourcesResponse{
		ConfiguredCount: len(servers),
		EnabledCount:    len(enabled),
		Results:         results,
	})
}

func (s *Server) handleSourcesTest(w http.ResponseWriter, r *http.Request) {
	var srv ExtraServer
	if err := decodeJSON(w, r, &srv); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	srv.Type = strings.ToLower(strings.TrimSpace(srv.Type))
	srv.URL = strings.TrimSpace(srv.URL)
	srv.APIKey = strings.TrimSpace(srv.APIKey)
	if srv.Type != "stremio" && srv.Type != "jellyfin" && srv.Type != "web" {
		writeJSON(w, http.StatusOK, TestSourceResponse{OK: false, Error: "Неизвестный тип сервера (поддерживаются: stremio, jellyfin, web)"})
		return
	}
	if _, ok := parseExtraServerURL(srv.Type, srv.URL); !ok {
		writeJSON(w, http.StatusOK, TestSourceResponse{OK: false, Error: "Укажите корректный http:// или https:// адрес"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), extTestTimeout)
	defer cancel()

	switch srv.Type {
	case "stremio":
		writeJSON(w, http.StatusOK, s.testStremioServer(ctx, srv))
	case "jellyfin":
		writeJSON(w, http.StatusOK, s.testJellyfinServer(ctx, srv))
	case "web":
		writeJSON(w, http.StatusOK, testWebTemplateServer(srv))
	}
}

func (s *Server) resolveExtraServer(ctx context.Context, srv ExtraServer, req ResolveSourcesRequest) ExtraServerResult {
	base := ExtraServerResult{
		ServerID:   srv.ID,
		ServerName: srv.Name,
		ServerType: srv.Type,
	}
	switch srv.Type {
	case "stremio":
		streams, err := s.resolveStremio(ctx, srv, req)
		if err != nil {
			base.Error = err.Error()
			return base
		}
		base.OK = true
		base.Streams = streams
		return base
	case "jellyfin":
		streams, err := s.resolveJellyfin(ctx, srv, req)
		if err != nil {
			base.Error = err.Error()
			return base
		}
		base.OK = true
		base.Streams = streams
		return base
	case "web":
		u, err := expandWebTemplate(srv.URL, req)
		if err != nil {
			base.Error = err.Error()
			return base
		}
		base.OK = true
		base.WebURL = u
		return base
	default:
		base.Error = "неподдерживаемый тип сервера"
		return base
	}
}

// ---------------------------------------------------------------------------
// Stremio Addon Protocol resolver & tester
// ---------------------------------------------------------------------------

func stremioBaseURL(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimRight(s, "/")
	low := strings.ToLower(s)
	if strings.HasSuffix(low, "/manifest.json") {
		s = s[:len(s)-len("/manifest.json")]
	}
	return strings.TrimRight(s, "/")
}

func (s *Server) testStremioServer(ctx context.Context, srv ExtraServer) TestSourceResponse {
	base := stremioBaseURL(srv.URL)
	allowedHost := extAllowedHost(base)
	hc, err := s.buildExtHTTPClient(allowedHost, extTestTimeout)
	if err != nil {
		return TestSourceResponse{OK: false, Error: err.Error()}
	}
	manifestURL := base + "/manifest.json"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manifestURL, nil)
	if err != nil {
		return TestSourceResponse{OK: false, Error: err.Error()}
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", defaultUserAgent)
	resp, err := hc.Do(req)
	if err != nil {
		return TestSourceResponse{OK: false, Error: err.Error()}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return TestSourceResponse{OK: false, Error: fmt.Sprintf("Сервер ответил HTTP %d", resp.StatusCode)}
	}
	var manifest struct {
		ID          string   `json:"id"`
		Name        string   `json:"name"`
		Version     string   `json:"version"`
		Description string   `json:"description"`
		Types       []string `json:"types"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, extJSONBodyLimit)).Decode(&manifest); err != nil {
		return TestSourceResponse{OK: false, Error: "Ответ не похож на Stremio manifest.json"}
	}
	if manifest.Name == "" && manifest.ID == "" {
		return TestSourceResponse{OK: false, Error: "Пустой manifest.json"}
	}
	var parts []string
	if manifest.Version != "" {
		parts = append(parts, "v"+manifest.Version)
	}
	if len(manifest.Types) > 0 {
		parts = append(parts, strings.Join(manifest.Types, ", "))
	}
	return TestSourceResponse{
		OK:      true,
		Name:    manifest.Name,
		Details: strings.Join(parts, " · "),
	}
}

type stremioStreamResponse struct {
	Streams []stremioStream `json:"streams"`
}

type stremioStream struct {
	Name          string `json:"name"`
	Title         string `json:"title"`
	Description   string `json:"description"`
	URL           string `json:"url"`
	ExternalURL   string `json:"externalUrl"`
	InfoHash      string `json:"infoHash"`
	BehaviorHints struct {
		Filename     string `json:"filename"`
		VideoSize    int64  `json:"videoSize"`
		ProxyHeaders struct {
			Request map[string]string `json:"request"`
		} `json:"proxyHeaders"`
	} `json:"behaviorHints"`
	Subtitles []struct {
		ID   string `json:"id"`
		URL  string `json:"url"`
		Lang string `json:"lang"`
	} `json:"subtitles"`
}

func (s *Server) resolveStremio(ctx context.Context, srv ExtraServer, req ResolveSourcesRequest) ([]ExtraStream, error) {
	if req.ImdbID == "" {
		return nil, fmt.Errorf("для Stremio-сервера нужен IMDb ID")
	}
	base := stremioBaseURL(srv.URL)
	allowedHost := extAllowedHost(base)
	hc, err := s.buildExtHTTPClient(allowedHost, extResolveTimeout)
	if err != nil {
		return nil, err
	}
	mediaType := "movie"
	id := req.ImdbID
	if req.IsSerial {
		mediaType = "series"
		sea := req.Season
		if sea <= 0 {
			sea = 1
		}
		ep := req.Episode
		if ep <= 0 {
			ep = 1
		}
		id = fmt.Sprintf("%s:%d:%d", req.ImdbID, sea, ep)
	}
	endpoint := fmt.Sprintf("%s/stream/%s/%s.json", base, mediaType, url.PathEscape(id))
	hreq, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	hreq.Header.Set("Accept", "application/json")
	hreq.Header.Set("User-Agent", defaultUserAgent)
	resp, err := hc.Do(hreq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil, nil
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var payload stremioStreamResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, extJSONBodyLimit)).Decode(&payload); err != nil {
		return nil, fmt.Errorf("некорректный ответ Stremio: %w", err)
	}

	out := make([]ExtraStream, 0, len(payload.Streams))
	torrentOnly := 0
	for i, st := range payload.Streams {
		if len(out) >= 40 {
			break
		}
		rawURL := strings.TrimSpace(st.URL)
		extURL := strings.TrimSpace(st.ExternalURL)
		if rawURL == "" && extURL == "" {
			if st.InfoHash != "" {
				torrentOnly++
			}
			continue
		}
		title, details := formatStremioLabels(st, i+1)
		if rawURL != "" {
			streamAllowedHost := ""
			if parsed, err := url.Parse(rawURL); err == nil && hostMatchesAllowed(parsed, allowedHost) {
				streamAllowedHost = allowedHost
			}
			if !isAllowedExtTarget(rawURL, streamAllowedHost) {
				continue
			}
			headers := sanitizeExtHeaders(st.BehaviorHints.ProxyHeaders.Request)
			tok := s.extStreams.register(rawURL, headers, streamAllowedHost)
			var subs []ExtraSubtitle
			for _, sub := range st.Subtitles {
				su := strings.TrimSpace(sub.URL)
				if su == "" {
					continue
				}
				subAllowedHost := ""
				if parsed, err := url.Parse(su); err == nil && hostMatchesAllowed(parsed, allowedHost) {
					subAllowedHost = allowedHost
				}
				if !isAllowedExtTarget(su, subAllowedHost) {
					continue
				}
				subTok := s.extStreams.register(su, headers, subAllowedHost)
				lbl := strings.TrimSpace(sub.Lang)
				if lbl == "" {
					lbl = strings.TrimSpace(sub.ID)
				}
				if lbl == "" {
					lbl = "Subtitles"
				}
				subs = append(subs, ExtraSubtitle{
					Lang:  strings.TrimSpace(sub.Lang),
					Label: lbl,
					URL:   "/api/ext/sub/" + subTok,
				})
			}
			out = append(out, ExtraStream{
				ID:         tok,
				Title:      title,
				Details:    details,
				PlayURL:    "/api/ext/stream/" + tok,
				StreamType: inferStreamType(rawURL),
				Subtitles:  subs,
			})
			continue
		}
		if extURL != "" {
			if u, err := url.Parse(extURL); err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" {
				out = append(out, ExtraStream{
					ID:          fmt.Sprintf("%s-ext-%d", srv.ID, i),
					Title:       title,
					Details:     details,
					ExternalURL: extURL,
				})
			}
		}
	}
	if len(out) == 0 && torrentOnly > 0 {
		return nil, fmt.Errorf("аддон вернул только торренты (%d) без прямых HTTP-потоков", torrentOnly)
	}
	return out, nil
}

func formatStremioLabels(st stremioStream, idx int) (title, details string) {
	name := strings.TrimSpace(strings.ReplaceAll(st.Name, "\n", " · "))
	desc := strings.TrimSpace(st.Title)
	if desc == "" {
		desc = strings.TrimSpace(st.Description)
	}
	lines := splitNonEmptyLines(desc)
	switch {
	case name != "" && len(lines) > 0:
		title = name + " — " + lines[0]
		if len(lines) > 1 {
			details = strings.Join(lines[1:], " · ")
		}
	case len(lines) > 0:
		title = lines[0]
		if len(lines) > 1 {
			details = strings.Join(lines[1:], " · ")
		}
	case name != "":
		title = name
	case st.BehaviorHints.Filename != "":
		title = st.BehaviorHints.Filename
	default:
		title = fmt.Sprintf("Поток #%d", idx)
	}
	if st.BehaviorHints.VideoSize > 0 {
		sz := formatBytesShort(st.BehaviorHints.VideoSize)
		if details == "" {
			details = sz
		} else if !strings.Contains(details, "GB") && !strings.Contains(details, "ГБ") && !strings.Contains(details, "MB") {
			details = details + " · " + sz
		}
	}
	return title, details
}

func splitNonEmptyLines(s string) []string {
	raw := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	var out []string
	for _, line := range raw {
		if t := strings.TrimSpace(line); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func sanitizeExtHeaders(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]string)
	for k, v := range in {
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if key == "" || val == "" || strings.ContainsAny(key+val, "\r\n") {
			continue
		}
		low := strings.ToLower(key)
		switch {
		case low == "user-agent", low == "referer", low == "origin",
			low == "authorization", low == "cookie", low == "accept",
			low == "accept-language", strings.HasPrefix(low, "x-"):
			out[key] = val
		}
	}
	return out
}

func inferStreamType(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return "direct"
	}
	p := strings.ToLower(u.Path)
	q := strings.ToLower(u.RawQuery)
	if strings.HasSuffix(p, ".m3u8") || strings.Contains(p, ".m3u8/") ||
		strings.Contains(q, ".m3u8") || strings.Contains(q, "format=hls") {
		return "hls"
	}
	return "direct"
}

// ---------------------------------------------------------------------------
// Jellyfin / Emby resolver & tester
// ---------------------------------------------------------------------------

func jellyfinHeaders(apiKey string) map[string]string {
	h := map[string]string{
		"Accept":     "application/json",
		"User-Agent": defaultUserAgent,
	}
	auth := `MediaBrowser Client="KinoWatch", Device="KinoWatch", DeviceId="kinowatch", Version="1.0"`
	if apiKey != "" {
		h["X-Emby-Token"] = apiKey
		auth += fmt.Sprintf(`, Token="%s"`, strings.ReplaceAll(apiKey, `"`, ""))
	}
	h["Authorization"] = auth
	return h
}

func (s *Server) testJellyfinServer(ctx context.Context, srv ExtraServer) TestSourceResponse {
	base := strings.TrimRight(srv.URL, "/")
	allowedHost := extAllowedHost(base)
	hc, err := s.buildExtHTTPClient(allowedHost, extTestTimeout)
	if err != nil {
		return TestSourceResponse{OK: false, Error: err.Error()}
	}
	endpoint := base + "/System/Info"
	if srv.APIKey == "" {
		endpoint = base + "/System/Info/Public"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return TestSourceResponse{OK: false, Error: err.Error()}
	}
	for k, v := range jellyfinHeaders(srv.APIKey) {
		req.Header.Set(k, v)
	}
	resp, err := hc.Do(req)
	if err != nil {
		return TestSourceResponse{OK: false, Error: err.Error()}
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return TestSourceResponse{OK: false, Error: "Неверный или отсутствующий API-ключ Jellyfin"}
	}
	if resp.StatusCode != http.StatusOK {
		return TestSourceResponse{OK: false, Error: fmt.Sprintf("Сервер ответил HTTP %d", resp.StatusCode)}
	}
	var info struct {
		ServerName  string `json:"ServerName"`
		Version     string `json:"Version"`
		ProductName string `json:"ProductName"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, extJSONBodyLimit)).Decode(&info); err != nil {
		return TestSourceResponse{OK: false, Error: "Не удалось прочитать ответ Jellyfin"}
	}
	prod := info.ProductName
	if prod == "" {
		prod = "Jellyfin"
	}
	details := prod
	if info.Version != "" {
		details += " " + info.Version
	}
	return TestSourceResponse{
		OK:      true,
		Name:    info.ServerName,
		Details: details,
	}
}

type jellyfinItemsResponse struct {
	Items []jellyfinItem `json:"Items"`
}

type jellyfinItem struct {
	ID                string                `json:"Id"`
	Name              string                `json:"Name"`
	OriginalTitle     string                `json:"OriginalTitle"`
	Type              string                `json:"Type"`
	ProductionYear    int                   `json:"ProductionYear"`
	IndexNumber       int                   `json:"IndexNumber"`
	ParentIndexNumber int                   `json:"ParentIndexNumber"`
	ProviderIds       map[string]string     `json:"ProviderIds"`
	MediaSources      []jellyfinMediaSource `json:"MediaSources"`
}

type jellyfinMediaSource struct {
	ID           string                `json:"Id"`
	Name         string                `json:"Name"`
	Container    string                `json:"Container"`
	Size         int64                 `json:"Size"`
	Bitrate      int64                 `json:"Bitrate"`
	MediaStreams []jellyfinMediaStream `json:"MediaStreams"`
}

type jellyfinMediaStream struct {
	Index                int    `json:"Index"`
	Type                 string `json:"Type"` // Video | Audio | Subtitle
	Codec                string `json:"Codec"`
	Language             string `json:"Language"`
	DisplayTitle         string `json:"DisplayTitle"`
	Title                string `json:"Title"`
	Width                int    `json:"Width"`
	Height               int    `json:"Height"`
	Channels             int    `json:"Channels"`
	IsTextSubtitleStream bool   `json:"IsTextSubtitleStream"`
}

func (s *Server) jellyfinGetJSON(ctx context.Context, hc *http.Client, headers map[string]string, addr string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, addr, nil)
	if err != nil {
		return err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("ошибка доступа Jellyfin (проверьте API-ключ)")
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("Jellyfin HTTP %d", resp.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, extJSONBodyLimit)).Decode(out)
}

func (s *Server) resolveJellyfin(ctx context.Context, srv ExtraServer, req ResolveSourcesRequest) ([]ExtraStream, error) {
	base := strings.TrimRight(srv.URL, "/")
	allowedHost := extAllowedHost(base)
	hc, err := s.buildExtHTTPClient(allowedHost, extResolveTimeout)
	if err != nil {
		return nil, err
	}
	headers := jellyfinHeaders(srv.APIKey)
	itemType := "Movie"
	if req.IsSerial {
		itemType = "Series"
	}

	var matched *jellyfinItem
	// 1. Exact IMDb provider ID lookup.
	if req.ImdbID != "" {
		q := url.Values{
			"Recursive":           {"true"},
			"IncludeItemTypes":    {itemType},
			"AnyProviderIdEquals": {"imdb." + req.ImdbID},
			"Fields":              {"ProviderIds,MediaSources,ProductionYear,OriginalTitle"},
			"Limit":               {"10"},
		}
		var res jellyfinItemsResponse
		if err := s.jellyfinGetJSON(ctx, hc, headers, base+"/Items?"+q.Encode(), &res); err != nil {
			return nil, err
		}
		if len(res.Items) > 0 {
			it := res.Items[0]
			matched = &it
		}
	}

	// 2. Fallback: search by original title, then Russian title.
	if matched == nil {
		tried := make(map[string]bool)
		for _, term := range []string{req.OriginalTitle, req.Title} {
			term = strings.TrimSpace(term)
			if term == "" || tried[strings.ToLower(term)] {
				continue
			}
			tried[strings.ToLower(term)] = true
			q := url.Values{
				"Recursive":        {"true"},
				"IncludeItemTypes": {itemType},
				"SearchTerm":       {term},
				"Fields":           {"ProviderIds,MediaSources,ProductionYear,OriginalTitle"},
				"Limit":            {"15"},
			}
			var res jellyfinItemsResponse
			if err := s.jellyfinGetJSON(ctx, hc, headers, base+"/Items?"+q.Encode(), &res); err != nil {
				return nil, err
			}
			if pick := pickJellyfinItem(res.Items, req); pick != nil {
				matched = pick
				break
			}
		}
	}
	if matched == nil {
		return nil, nil
	}

	target := *matched
	if req.IsSerial {
		sea := req.Season
		if sea <= 0 {
			sea = 1
		}
		ep := req.Episode
		if ep <= 0 {
			ep = 1
		}
		q := url.Values{
			"Fields": {"MediaSources"},
			"Season": {strconv.Itoa(sea)},
		}
		var eps jellyfinItemsResponse
		if err := s.jellyfinGetJSON(ctx, hc, headers, fmt.Sprintf("%s/Shows/%s/Episodes?%s", base, url.PathEscape(matched.ID), q.Encode()), &eps); err != nil {
			return nil, err
		}
		var epMatch *jellyfinItem
		for i := range eps.Items {
			e := eps.Items[i]
			if e.IndexNumber == ep && (e.ParentIndexNumber == 0 || e.ParentIndexNumber == sea) {
				epMatch = &e
				break
			}
		}
		if epMatch == nil {
			// Some servers index seasons via ParentIndexNumber without Season query match; fetch full list as fallback.
			var allEps jellyfinItemsResponse
			if err := s.jellyfinGetJSON(ctx, hc, headers, fmt.Sprintf("%s/Shows/%s/Episodes?Fields=MediaSources", base, url.PathEscape(matched.ID)), &allEps); err == nil {
				for i := range allEps.Items {
					e := allEps.Items[i]
					if e.ParentIndexNumber == sea && e.IndexNumber == ep {
						epMatch = &e
						break
					}
				}
			}
		}
		if epMatch == nil {
			return nil, fmt.Errorf("серия S%dE%d не найдена на сервере", sea, ep)
		}
		target = *epMatch
	}

	sources := target.MediaSources
	if len(sources) == 0 {
		var pb struct {
			MediaSources []jellyfinMediaSource `json:"MediaSources"`
		}
		if err := s.jellyfinGetJSON(ctx, hc, headers, fmt.Sprintf("%s/Items/%s/PlaybackInfo", base, url.PathEscape(target.ID)), &pb); err == nil {
			sources = pb.MediaSources
		}
	}
	if len(sources) == 0 {
		sources = []jellyfinMediaSource{{ID: target.ID, Name: target.Name}}
	}

	// Stream auth headers kept server-side in extStreams (never placed into query strings).
	streamHeaders := jellyfinHeaders(srv.APIKey)
	delete(streamHeaders, "Accept")

	out := make([]ExtraStream, 0, len(sources)*2)
	for _, ms := range sources {
		msID := ms.ID
		if msID == "" {
			msID = target.ID
		}
		var subs []ExtraSubtitle
		for _, st := range ms.MediaStreams {
			if !strings.EqualFold(st.Type, "Subtitle") || !st.IsTextSubtitleStream {
				continue
			}
			subURL := fmt.Sprintf("%s/Videos/%s/%s/Subtitles/%d/0/Stream.vtt",
				base, url.PathEscape(target.ID), url.PathEscape(msID), st.Index)
			subTok := s.extStreams.register(subURL, streamHeaders, allowedHost)
			lbl := strings.TrimSpace(st.DisplayTitle)
			if lbl == "" {
				lbl = strings.TrimSpace(st.Title)
			}
			if lbl == "" {
				lbl = strings.TrimSpace(st.Language)
			}
			if lbl == "" {
				lbl = fmt.Sprintf("Sub %d", st.Index)
			}
			subs = append(subs, ExtraSubtitle{
				Lang:  strings.TrimSpace(st.Language),
				Label: lbl,
				URL:   "/api/ext/sub/" + subTok,
			})
		}

		label := strings.TrimSpace(ms.Name)
		if label == "" {
			label = target.Name
		}
		details := formatJellyfinDetails(ms)

		// 1. Direct Play (original container, zero transcoding, best for ExoPlayer & MP4).
		directURL := fmt.Sprintf("%s/Videos/%s/stream?static=true&MediaSourceId=%s",
			base, url.PathEscape(target.ID), url.QueryEscape(msID))
		directTok := s.extStreams.register(directURL, streamHeaders, allowedHost)
		out = append(out, ExtraStream{
			ID:         directTok,
			Title:      label + " · Прямой поток",
			Details:    details,
			PlayURL:    "/api/ext/stream/" + directTok,
			StreamType: "direct",
			Subtitles:  subs,
		})

		// 2. Compatible HLS stream (transcodes AC3/DTS/MKV to H.264/AAC for browser playback on PC).
		hlsURL := fmt.Sprintf("%s/Videos/%s/master.m3u8?DeviceId=kinowatch&MediaSourceId=%s&VideoCodec=h264&AudioCodec=aac&TranscodingMaxAudioChannels=2&SegmentContainer=ts",
			base, url.PathEscape(target.ID), url.QueryEscape(msID))
		hlsTok := s.extStreams.register(hlsURL, streamHeaders, allowedHost)
		hlsDetails := "HLS (совместимый H.264/AAC)"
		if details != "" {
			hlsDetails = details + " · " + hlsDetails
		}
		out = append(out, ExtraStream{
			ID:         hlsTok,
			Title:      label + " · HLS",
			Details:    hlsDetails,
			PlayURL:    "/api/ext/stream/" + hlsTok,
			StreamType: "hls",
			Subtitles:  subs,
		})
	}
	return out, nil
}

func pickJellyfinItem(items []jellyfinItem, req ResolveSourcesRequest) *jellyfinItem {
	bestIdx, bestScore := -1, 0
	for i, it := range items {
		score := 0
		if req.ImdbID != "" {
			for k, v := range it.ProviderIds {
				if strings.EqualFold(k, "imdb") && strings.EqualFold(strings.TrimSpace(v), req.ImdbID) {
					score += 100
				}
			}
		}
		if sameName(it.Name, req.Title) || sameName(it.Name, req.OriginalTitle) ||
			sameName(it.OriginalTitle, req.OriginalTitle) || sameName(it.OriginalTitle, req.Title) {
			score += 10
		}
		if score == 0 {
			continue
		}
		if req.Year > 0 && it.ProductionYear > 0 {
			diff := abs(it.ProductionYear - req.Year)
			if diff == 0 {
				score += 4
			} else if diff == 1 {
				score += 2
			} else if score < 100 {
				continue
			}
		}
		if score > bestScore {
			bestScore = score
			bestIdx = i
		}
	}
	if bestIdx < 0 {
		return nil
	}
	it := items[bestIdx]
	return &it
}

func formatJellyfinDetails(ms jellyfinMediaSource) string {
	var parts []string
	if ms.Container != "" {
		parts = append(parts, strings.ToUpper(ms.Container))
	}
	var res, vcodec string
	var audios int
	for _, st := range ms.MediaStreams {
		switch strings.ToLower(st.Type) {
		case "video":
			if res == "" && (st.Width > 0 || st.Height > 0) {
				switch {
				case st.Width >= 3800 || st.Height >= 2000:
					res = "4K"
				case st.Width >= 1800 || st.Height >= 1000:
					res = "1080p"
				case st.Width >= 1200 || st.Height >= 700:
					res = "720p"
				case st.Height > 0:
					res = fmt.Sprintf("%dp", st.Height)
				}
			}
			if vcodec == "" && st.Codec != "" {
				vcodec = strings.ToUpper(st.Codec)
			}
		case "audio":
			audios++
		}
	}
	if res != "" {
		parts = append(parts, res)
	}
	if vcodec != "" {
		parts = append(parts, vcodec)
	}
	if audios > 0 {
		parts = append(parts, fmt.Sprintf("%d аудио", audios))
	}
	if ms.Size > 0 {
		parts = append(parts, formatBytesShort(ms.Size))
	}
	return strings.Join(parts, " · ")
}

func formatBytesShort(n int64) string {
	const (
		mb = 1024 * 1024
		gb = 1024 * mb
	)
	switch {
	case n >= gb:
		return fmt.Sprintf("%.1f ГБ", float64(n)/float64(gb))
	case n >= mb:
		return fmt.Sprintf("%d МБ", n/mb)
	default:
		return fmt.Sprintf("%d Б", n)
	}
}

// ---------------------------------------------------------------------------
// External Web URL template resolver & tester
// ---------------------------------------------------------------------------

func expandWebTemplate(tpl string, req ResolveSourcesRequest) (string, error) {
	if strings.Contains(tpl, "{kp}") && req.KinopoiskID <= 0 {
		return "", fmt.Errorf("у тайтла нет ID КиноПоиска")
	}
	imdbNum := strings.TrimPrefix(req.ImdbID, "tt")
	if (strings.Contains(tpl, "{imdb}") || strings.Contains(tpl, "{imdb_num}")) && req.ImdbID == "" {
		return "", fmt.Errorf("у тайтла нет IMDb ID")
	}
	orig := req.OriginalTitle
	if orig == "" {
		orig = req.Title
	}
	yearStr := ""
	if req.Year > 0 {
		yearStr = strconv.Itoa(req.Year)
	}
	seaStr, epStr := "", ""
	if req.IsSerial {
		sea := req.Season
		if sea <= 0 {
			sea = 1
		}
		ep := req.Episode
		if ep <= 0 {
			ep = 1
		}
		seaStr = strconv.Itoa(sea)
		epStr = strconv.Itoa(ep)
	}
	kpStr := ""
	if req.KinopoiskID > 0 {
		kpStr = strconv.Itoa(req.KinopoiskID)
	}
	repl := strings.NewReplacer(
		"{kp}", kpStr,
		"{imdb}", req.ImdbID,
		"{imdb_num}", imdbNum,
		"{title}", url.QueryEscape(req.Title),
		"{original}", url.QueryEscape(orig),
		"{year}", yearStr,
		"{season}", seaStr,
		"{episode}", epStr,
	)
	out := repl.Replace(strings.TrimSpace(tpl))
	u, err := url.Parse(out)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return "", fmt.Errorf("некорректный итоговый URL")
	}
	return out, nil
}

func testWebTemplateServer(srv ExtraServer) TestSourceResponse {
	sample, err := expandWebTemplate(srv.URL, ResolveSourcesRequest{
		Title:         "Интерстеллар",
		OriginalTitle: "Interstellar",
		Year:          2014,
		ImdbID:        "tt0816692",
		KinopoiskID:   258687,
		IsSerial:      true,
		Season:        1,
		Episode:       1,
	})
	if err != nil {
		return TestSourceResponse{OK: false, Error: err.Error()}
	}
	return TestSourceResponse{OK: true, Details: sample}
}

// ---------------------------------------------------------------------------
// External stream / HLS / subtitle proxy handlers
// ---------------------------------------------------------------------------

func (s *Server) signExtHLS(tok, raw string) string {
	mac := hmac.New(sha256.New, s.hlsKey)
	mac.Write([]byte("ext:"))
	mac.Write([]byte(tok))
	mac.Write([]byte("|"))
	mac.Write([]byte(raw))
	return hex.EncodeToString(mac.Sum(nil))
}

func (s *Server) proxiedExtHLSURL(tok, raw string) string {
	return "/api/ext/stream/" + url.PathEscape(tok) + "/hls?u=" + url.QueryEscape(raw) + "&s=" + s.signExtHLS(tok, raw)
}

func (s *Server) handleExtStream(w http.ResponseWriter, r *http.Request) {
	tok := strings.TrimSpace(r.PathValue("token"))
	entry, ok := s.extStreams.lookup(tok)
	if !ok {
		writeErr(w, http.StatusNotFound, "external stream expired or not found")
		return
	}
	s.proxyExtMedia(w, r, tok, entry.targetURL, entry)
}

func (s *Server) handleExtHLS(w http.ResponseWriter, r *http.Request) {
	tok := strings.TrimSpace(r.PathValue("token"))
	raw := r.URL.Query().Get("u")
	sig := r.URL.Query().Get("s")
	if tok == "" || raw == "" || !hmac.Equal([]byte(s.signExtHLS(tok, raw)), []byte(sig)) {
		writeErr(w, http.StatusForbidden, "invalid external stream token")
		return
	}
	entry, ok := s.extStreams.lookup(tok)
	if !ok {
		writeErr(w, http.StatusNotFound, "external stream expired or not found")
		return
	}
	s.proxyExtMedia(w, r, tok, raw, entry)
}

func (s *Server) proxyExtMedia(w http.ResponseWriter, r *http.Request, tok, rawURL string, entry extStreamEntry) {
	if !isAllowedExtTarget(rawURL, entry.allowedHost) {
		writeErr(w, http.StatusBadRequest, "forbidden stream target")
		return
	}
	hc, err := s.buildExtHTTPClient(entry.allowedHost, 0)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	method := http.MethodGet
	if r.Method == http.MethodHead {
		method = http.MethodHead
	}
	req, err := http.NewRequestWithContext(r.Context(), method, rawURL, nil)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	for k, v := range entry.headers {
		req.Header.Set(k, v)
	}
	if req.Header.Get("User-Agent") == "" {
		req.Header.Set("User-Agent", hlsUserAgent)
	}
	for _, h := range []string{"Range", "If-Range", "If-None-Match", "If-Modified-Since"} {
		if v := r.Header.Get(h); v != "" {
			req.Header.Set(h, v)
		}
	}

	resp, err := hc.Do(req)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	defer resp.Body.Close()

	finalURL := resp.Request.URL
	if finalURL == nil {
		finalURL, _ = url.Parse(rawURL)
	}
	ctLow := strings.ToLower(resp.Header.Get("Content-Type"))
	isManifest := method == http.MethodGet && resp.StatusCode == http.StatusOK &&
		(strings.Contains(ctLow, "mpegurl") || strings.HasSuffix(strings.ToLower(finalURL.Path), ".m3u8"))

	reader := bufio.NewReaderSize(resp.Body, 32*1024)
	if !isManifest && method == http.MethodGet && resp.StatusCode == http.StatusOK && r.Header.Get("Range") == "" &&
		(ctLow == "" || strings.HasPrefix(ctLow, "text/plain") || strings.HasPrefix(ctLow, "application/octet-stream")) {
		if peek, perr := reader.Peek(7); perr == nil && strings.HasPrefix(string(peek), "#EXTM3U") {
			isManifest = true
		}
	}

	if isManifest {
		body, rerr := io.ReadAll(io.LimitReader(reader, extManifestBodyLimit))
		if rerr != nil {
			writeErr(w, http.StatusBadGateway, rerr.Error())
			return
		}
		rewritten := s.rewriteExtManifest(string(body), finalURL, tok, entry.allowedHost)
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(resp.StatusCode)
		_, _ = io.WriteString(w, rewritten)
		return
	}

	for _, h := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"} {
		if v := resp.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(resp.StatusCode)
	if method == http.MethodHead {
		return
	}
	_, _ = io.Copy(w, reader)
}

func (s *Server) rewriteExtManifest(body string, base *url.URL, tok, allowedHost string) string {
	lines := strings.Split(body, "\n")
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		if strings.HasPrefix(trimmed, "#") {
			if strings.Contains(trimmed, `URI="`) {
				lines[i] = hlsAttrURIRe.ReplaceAllStringFunc(line, func(m string) string {
					sub := hlsAttrURIRe.FindStringSubmatch(m)
					if len(sub) != 2 {
						return m
					}
					resolved := resolveRef(base, sub[1])
					if !isAllowedExtTarget(resolved, allowedHost) {
						return m
					}
					return `URI="` + s.proxiedExtHLSURL(tok, resolved) + `"`
				})
			}
			continue
		}
		resolved := resolveRef(base, trimmed)
		if !isAllowedExtTarget(resolved, allowedHost) {
			continue
		}
		lines[i] = strings.Replace(line, trimmed, s.proxiedExtHLSURL(tok, resolved), 1)
	}
	return strings.Join(lines, "\n")
}

func (s *Server) handleExtSubtitle(w http.ResponseWriter, r *http.Request) {
	tok := strings.TrimSpace(r.PathValue("token"))
	entry, ok := s.extStreams.lookup(tok)
	if !ok {
		writeErr(w, http.StatusNotFound, "external subtitle expired or not found")
		return
	}
	if !isAllowedExtTarget(entry.targetURL, entry.allowedHost) {
		writeErr(w, http.StatusBadRequest, "forbidden subtitle target")
		return
	}
	hc, err := s.buildExtHTTPClient(entry.allowedHost, 15*time.Second)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, entry.targetURL, nil)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	for k, v := range entry.headers {
		req.Header.Set(k, v)
	}
	if req.Header.Get("User-Agent") == "" {
		req.Header.Set("User-Agent", defaultUserAgent)
	}
	resp, err := hc.Do(req)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		writeErr(w, http.StatusBadGateway, fmt.Sprintf("subtitle upstream HTTP %d", resp.StatusCode))
		return
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, extSubBodyLimit))
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	w.Header().Set("Content-Type", "text/vtt; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, srtToWebVTT(string(body)))
}
