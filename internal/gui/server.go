package gui

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/domain"
	"github.com/FenixUzb/kinowatch-desktop/internal/lib/fsutil"
	"github.com/FenixUzb/kinowatch-desktop/internal/services/kinopubapi"
)

// Server hosts the REST API, the SSE event stream and the embedded SPA.
type Server struct {
	version      string
	static       fs.FS
	hub          *Hub
	mgr          *JobManager
	createJobMu  sync.Mutex // duplicate check and registration must be atomic
	settings     *settingsStore
	watches      *watchList
	watchCheckMu sync.Mutex
	watchSweepMu sync.Mutex
	findNew      func(context.Context, Watch) ([]string, int, int, error)
	updater      *updateChecker
	unsent       *unsentMarks
	tools        *toolInstaller
	restart      func() // set by main to re-exec the freshly installed binary
	mux          *http.ServeMux

	// kino.watch official-API device login (background poll) state.
	kpMu    sync.Mutex
	kpLogin *kpLoginSession

	// kpLogoutGen is bumped on every logout. Each cached client captures the
	// generation at build time and refuses to persist refreshed tokens once it
	// changes, so a late background refresh can't resurrect a cleared session.
	kpLogoutGen atomic.Int64

	// backfilling guards the out-of-band library metadata recovery, so repeated
	// scans can't stack up background workers competing for the shared API
	// client (whose mutex serializes every other discovery request behind them).
	backfilling atomic.Bool

	// Cached discovery client (one per server so refreshes serialize). Shared by
	// discovery, preview and the download engine so all token refreshes funnel
	// through one client's mutex (kino.watch rotates the refresh token each time).
	kpClientMu     sync.Mutex
	kpClientCached *kinopubapi.Client

	// Per-process secret signing the in-app player's HLS proxy URLs, so the
	// proxy only fetches URLs this server itself produced (not an open proxy).
	hlsKey []byte
	// hlsSem bounds concurrent upstream fetches to kino.watch's CDN: hls.js loads
	// every audio/video rendition playlist at once, and the CDN rate-limits the
	// burst with transient 403s. Smoothing the burst keeps playback reliable.
	hlsSem chan struct{}
	// prefetch keeps the rest of the episode being watched in RAM.
	prefetch *prefetcher

	// Cached HLS fetch client, so every proxied segment shares ONE connection
	// pool. Building a client per request gave each segment its own pool: no
	// connection was ever reused (a TCP+TLS handshake per segment) and each
	// discarded transport was left holding an idle connection — with its reader
	// and writer goroutines — that nothing would ever reap. Keyed by the proxy
	// setting so a settings change rebuilds it.
	hlsClientMu     sync.Mutex
	hlsClientProxy  string
	hlsClientCached *http.Client

	// uhdOK caches that this device's 4K/HEVC support has been enabled, so the
	// API includes 2160p files. Enabled lazily on first catalog/stream use.
	uhdMu sync.Mutex
	uhdOK bool

	// Local-network (phone/tablet Wi-Fi) access.
	allowLAN atomic.Bool
	lanMu    sync.Mutex
	lanLn    net.Listener
	lanSrv   *http.Server
	lanPort  int

	// Phone remote, paired devices and watching together (remote.go, room.go).
	remote     *remoteHub
	room       *room
	devices    *deviceStore
	remoteOnly bool // the network listener serves nothing else

	// In-RAM LRU caches for posters (256 MB) and kino.watch API JSON (64 MB).
	imgCache *ramCache
	apiCache *ramCache

	// Ephemeral registry of resolved streams and subtitles from user-configured extra servers.
	extStreams *extStreamStore
}

// NewServer builds the HTTP handler. static is the embedded frontend (rooted at
// the build output directory).
func NewServer(version string, static fs.FS) *Server {
	cleanupOldExecutable()    // remove a leftover binary from a previous self-update
	ensureManagedBinOnPath()  // so a previously installed ffmpeg/ffprobe is found
	ensureSystemToolsOnPath() // so a system ffmpeg (Homebrew, …) is found from a .app launch
	hub := newHub()
	s := &Server{
		version:  version,
		static:   static,
		hub:      hub,
		mgr:      newJobManager(hub),
		settings: newSettingsStore(),
		watches:  newWatchList(),
		updater:  newUpdateChecker(version),
		tools:    &toolInstaller{},
		remote:   newRemoteHub(),
		room:     newRoom(),
		devices:  newDeviceStore(),
		hlsKey:   randomKey(32),
		hlsSem:   make(chan struct{}, budget("KINOWATCH_HLS_CONCURRENCY", 6, 4)),
		imgCache:   newRAMCache(int64(budget("KINOWATCH_IMG_CACHE_MB", 256, 48)) << 20),
		apiCache:   newRAMCache(int64(budget("KINOWATCH_API_CACHE_MB", 64, 12)) << 20),
		extStreams: newExtStreamStore(),
	}
	s.prefetch = newPrefetcher(s.fetchSegment, s.prefetchLimit)
	s.unsent = newUnsentMarks(unsentPath(), s.sendUnsentMarks)
	// Teach the scheduler how to launch a job: resolve the single shared API
	// client (nil when not signed in → run() fails the job with a clear message)
	// and start the run goroutine. Sharing one client across discovery and every
	// download serializes refresh-token rotations through its mutex (kino.watch
	// invalidates the old token on each refresh, so independent clients would
	// lock the account out).
	s.mgr.startFn = func(j *Job) {
		apiClient, _ := s.kpClient()
		go s.mgr.run(context.Background(), j, j.cfg, j.seedTitles, j.title, j.posterURL, apiClient)
	}
	s.mgr.setMaxActive(maxActiveDownloads)
	// From here the limit tunes itself: one title at a time by default, a second
	// lent out while the shared segment controller reports the pipe going unused.
	s.mgr.startAdaptiveAdmission()
	s.findNew = s.findNewEpisodes
	s.mgr.onNotify = func(title, body string) {
		if s.settings.get().DesktopNotifications {
			sendDesktopNotification(title, body)
		}
	}
	// Restore the persisted queue: downloads interrupted by a restart come back
	// as paused cards (failed ones keep their error) with Resume/Retry working —
	// the engine skips completed episodes and continues partial .hls-tmp segments.
	s.mgr.attachStore(newJobStore())
	s.routes()
	if s.settings.get().AllowLAN {
		s.syncLANListener(true)
	}
	return s
}

// SetAllowLAN turns local-network (Wi-Fi phone) access on or off.
func (s *Server) SetAllowLAN(allow bool) { s.syncLANListener(allow) }

// CloseAux stops any auxiliary listeners (such as the LAN listener) on shutdown.
func (s *Server) CloseAux() { s.syncLANListener(false) }

// StopDownloads pauses running downloads and waits for them to save what they
// hold in memory. Call it before the process exits or restarts.
func (s *Server) StopDownloads() { s.mgr.stopForExit(90 * time.Second) }

// Tray helpers exposed to cmd/kinowatch-desktop.
func (s *Server) OutputPath() string { return s.settings.get().OutputPath }
func (s *Server) OpenOutputFolder() error {
	p := s.settings.get().OutputPath
	if p == "" {
		return fmt.Errorf("output folder is not configured")
	}
	return openInOS(p, false)
}
func (s *Server) ActiveJobCount() int           { return s.mgr.activeCount() }
func (s *Server) PauseOrResumeAll() (bool, int) { return s.mgr.pauseOrResumeAll() }
func (s *Server) CheckAllWatchesAsync()         { go s.checkAllWatches(context.Background()) }

// SetRestart registers a function the server calls to re-exec the process after
// an in-place update has been installed.
func (s *Server) SetRestart(fn func()) { s.restart = fn }

// Handler returns the root http.Handler. There is no auth gate: local features
// (Library, Doctor, Settings, the folder picker) work without signing in;
// kino.watch operations (preview/download) fail with a clear error when no
// credentials are available, which the UI surfaces and prompts to sign in.
//
// All routes sit behind guardLocalOnly, which protects this credential-holding
// localhost server from web pages: it rejects requests whose Host is not a
// loopback address (defeating DNS-rebinding) and cross-origin requests carrying
// a foreign Origin (defeating a malicious site's direct fetch to 127.0.0.1).
func (s *Server) Handler() http.Handler {
	gzipped := withGzip(s.mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		allowLAN := s.allowLAN.Load()
		hostOK := isLoopbackHost(r.Host) || (allowLAN && isLANHost(r.Host))
		if !hostOK {
			writeErr(w, http.StatusForbidden, "forbidden: this server only accepts local requests")
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" && !originAllowedFor(origin, r.Host, allowLAN) {
			writeErr(w, http.StatusForbidden, "forbidden: cross-origin request")
			return
		}
		gzipped.ServeHTTP(w, r)
	})
}

func originAllowedFor(origin, host string, allowLAN bool) bool {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	if u.Host == host || isLoopbackHost(u.Host) {
		return true
	}
	return allowLAN && isLANHost(u.Host)
}

// guardLocalOnly wraps the mux with anti-rebinding / anti-CSRF checks suitable
// for a loopback-only control server.
func guardLocalOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isLoopbackHost(r.Host) {
			writeErr(w, http.StatusForbidden, "forbidden: this server only accepts loopback requests")
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" && !originAllowed(origin, r.Host) {
			writeErr(w, http.StatusForbidden, "forbidden: cross-origin request")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// originAllowed reports whether a request's Origin is acceptable for this
// loopback-only control server. It accepts an exact host match, or any loopback
// origin — so localhost ↔ 127.0.0.1 ↔ ::1 mixups and the Vite dev proxy work
// without weakening security: a real cross-site Origin (an external domain) is
// still rejected, and the isLoopbackHost(r.Host) check above already defeats
// DNS-rebinding regardless of Origin.
func originAllowed(origin, host string) bool {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	if u.Host == host {
		return true
	}
	return isLoopbackHost(u.Host)
}

// isLoopbackHost reports whether the Host header refers to a loopback address.
// An empty Host (HTTP/1.0 or some proxies) is accepted because the listener
// itself is bound to loopback.
func isLoopbackHost(host string) bool {
	if host == "" {
		return true
	}
	h, _, err := net.SplitHostPort(host)
	if err != nil {
		h = host
	}
	if strings.EqualFold(h, "localhost") {
		return true
	}
	if ip := net.ParseIP(h); ip != nil {
		return ip.IsLoopback()
	}
	return false
}

func (s *Server) routes() {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/state", s.handleState)
	mux.HandleFunc("GET /api/events", s.handleEvents)

	// kino.watch official-API (device-code) auth.
	mux.HandleFunc("GET /api/kp/status", s.handleKPStatus)
	mux.HandleFunc("GET /api/kp/user", s.handleKPUser)
	mux.HandleFunc("POST /api/kp/login", s.handleKPLogin)
	mux.HandleFunc("POST /api/kp/logout", s.handleKPLogout)

	// Discovery (search / tops / catalog / collections / item details).
	mux.HandleFunc("GET /api/discover/search", s.handleDiscoverSearch)
	mux.HandleFunc("GET /api/discover/items", s.handleDiscoverItems)
	mux.HandleFunc("GET /api/discover/top", s.handleDiscoverTop)
	mux.HandleFunc("GET /api/discover/collections", s.handleDiscoverCollections)
	mux.HandleFunc("GET /api/discover/collection", s.handleDiscoverCollection)
	mux.HandleFunc("GET /api/discover/bookmarks", s.handleDiscoverBookmarks)
	mux.HandleFunc("GET /api/discover/bookmark", s.handleDiscoverBookmark)
	mux.HandleFunc("GET /api/discover/item-bookmarks", s.handleDiscoverItemBookmarks)
	mux.HandleFunc("POST /api/discover/bookmarks/toggle", s.handleDiscoverToggleBookmark)
	mux.HandleFunc("POST /api/discover/watching/toggle", s.handleDiscoverToggleWatched)
	mux.HandleFunc("GET /api/discover/genres", s.handleDiscoverGenres)
	mux.HandleFunc("GET /api/discover/countries", s.handleDiscoverCountries)
	mux.HandleFunc("GET /api/discover/history", s.handleDiscoverHistory)
	mux.HandleFunc("GET /api/discover/watching", s.handleDiscoverWatching)
	mux.HandleFunc("GET /api/discover/item", s.handleDiscoverItem)
	mux.HandleFunc("GET /api/discover/pick", s.handlePick)
	mux.HandleFunc("GET /api/discover/similar", s.handleDiscoverSimilar)
	mux.HandleFunc("GET /api/discover/series", s.handleDiscoverSeries)
	mux.HandleFunc("GET /api/discover/stream", s.handleDiscoverStream)
	mux.HandleFunc("POST /api/discover/marktime", s.handleDiscoverMarkTime)
	mux.HandleFunc("GET /api/hls", s.handleHLSProxy)
	mux.HandleFunc("POST /api/hls/prefetch", s.handlePrefetch)
	mux.HandleFunc("DELETE /api/hls/prefetch", s.handlePrefetchStop)
	mux.HandleFunc("GET /api/subtitle", s.handleSubtitleProxy)
	mux.HandleFunc("POST /api/sources/resolve", s.handleSourcesResolve)
	mux.HandleFunc("POST /api/sources/test", s.handleSourcesTest)
	mux.HandleFunc("GET /api/ext/stream/{token}", s.handleExtStream)
	mux.HandleFunc("HEAD /api/ext/stream/{token}", s.handleExtStream)
	mux.HandleFunc("GET /api/ext/stream/{token}/hls", s.handleExtHLS)
	mux.HandleFunc("GET /api/ext/sub/{token}", s.handleExtSubtitle)
	mux.HandleFunc("POST /api/player/lease", s.handlePlaybackLease)
	mux.HandleFunc("POST /api/player/external", s.handleExternalPlayer)
	mux.HandleFunc("POST /api/player/screenshot", s.handleSaveScreenshot)

	// Skip markers, TV, comments, trailers, votes, watchlist, people, RAM stats, speed test.
	mux.HandleFunc("GET /api/skip/segments", s.handleSkipSegments)
	mux.HandleFunc("GET /api/discover/tv", s.handleDiscoverTV)
	mux.HandleFunc("GET /api/discover/comments", s.handleDiscoverComments)
	mux.HandleFunc("GET /api/discover/trailer", s.handleDiscoverTrailer)
	mux.HandleFunc("POST /api/discover/vote", s.handleDiscoverVote)
	mux.HandleFunc("POST /api/discover/watchlist/toggle", s.handleDiscoverToggleWatchlist)
	mux.HandleFunc("POST /api/discover/history/clear", s.handleDiscoverClearHistory)
	mux.HandleFunc("GET /api/discover/person", s.handleDiscoverPerson)
	mux.HandleFunc("GET /api/discover/ramstats", s.handleRAMStats)
	mux.HandleFunc("POST /api/discover/ramcache/clear", s.handleRAMCacheClear)
	mux.HandleFunc("GET /api/device/info", s.handleDeviceInfo)
	mux.HandleFunc("POST /api/device/server", s.handleDeviceServer)
	mux.HandleFunc("GET /api/speedtest/probe", s.handleSpeedtestProbe)

	mux.HandleFunc("GET /api/remote/hello", s.handleRemoteHello)
	mux.HandleFunc("POST /api/remote/code", s.handleRemoteCode)
	mux.HandleFunc("POST /api/remote/pair", s.handleRemotePair)
	mux.HandleFunc("GET /api/remote/access", s.handleRemoteAccess)
	mux.HandleFunc("POST /api/remote/access", s.handleRemoteAccess)
	mux.HandleFunc("GET /api/remote/poll", s.handleRemotePoll)
	mux.HandleFunc("GET /api/remote/state", s.handleRemoteState)
	mux.HandleFunc("POST /api/remote/state", s.handleRemoteReport)
	mux.HandleFunc("POST /api/remote/command", s.handleRemoteCommand)
	mux.HandleFunc("GET /api/devices", s.handleDevices)
	mux.HandleFunc("DELETE /api/devices", s.handleDeviceForget)
	mux.HandleFunc("POST /api/devices/pair", s.handleDevicePair)
	mux.HandleFunc("POST /api/devices/open", s.handleDeviceOpen)
	mux.HandleFunc("GET /api/room", s.handleRoom)
	mux.HandleFunc("POST /api/room", s.handleRoom)
	mux.HandleFunc("DELETE /api/room", s.handleRoom)

	mux.HandleFunc("GET /api/ffmpeg", s.handleFFmpeg)
	mux.HandleFunc("GET /api/network", s.handleNetwork)
	mux.HandleFunc("GET /api/system/disk", s.handleDiskSpace)
	mux.HandleFunc("GET /api/system/autostart", s.handleGetAutostart)
	mux.HandleFunc("PUT /api/system/autostart", s.handlePutAutostart)

	mux.HandleFunc("GET /api/deps", s.handleDeps)
	mux.HandleFunc("POST /api/deps/install", s.handleDepsInstall)

	mux.HandleFunc("GET /api/update", s.handleUpdateCheck)
	mux.HandleFunc("POST /api/update/apply", s.handleUpdateApply)

	mux.HandleFunc("GET /api/settings", s.handleGetSettings)
	mux.HandleFunc("PUT /api/settings", s.handlePutSettings)

	mux.HandleFunc("POST /api/preview", s.handlePreview)

	mux.HandleFunc("GET /api/jobs", s.handleListJobs)
	mux.HandleFunc("POST /api/jobs", s.handleCreateJob)
	mux.HandleFunc("POST /api/jobs/clear", s.handleClearJobs)
	mux.HandleFunc("GET /api/jobs/{id}", s.handleGetJob)
	mux.HandleFunc("DELETE /api/jobs/{id}", s.handleDeleteJob)
	mux.HandleFunc("GET /api/jobs/{id}/leftovers", s.handleJobLeftovers)
	mux.HandleFunc("POST /api/jobs/{id}/cancel", s.handleCancelJob)
	mux.HandleFunc("POST /api/jobs/{id}/retry", s.handleRetryJob)
	mux.HandleFunc("POST /api/jobs/{id}/retry-episode", s.handleRetryEpisode)
	mux.HandleFunc("POST /api/jobs/{id}/prioritize", s.handlePrioritizeJob)
	mux.HandleFunc("POST /api/jobs/{id}/prioritize-episode", s.handlePrioritizeEpisode)
	mux.HandleFunc("POST /api/jobs/{id}/pause", s.handlePauseJob)
	mux.HandleFunc("POST /api/jobs/{id}/resume", s.handleResumeJob)
	mux.HandleFunc("POST /api/jobs/{id}/pause-episode", s.handlePauseEpisode)
	mux.HandleFunc("POST /api/jobs/{id}/cancel-episode", s.handleCancelEpisode)
	mux.HandleFunc("POST /api/jobs/{id}/resume-episode", s.handleResumeEpisode)
	mux.HandleFunc("POST /api/jobs/{id}/audio", s.handleAudioAnswer)

	mux.HandleFunc("GET /api/watches", s.handleListWatches)
	mux.HandleFunc("POST /api/watches", s.handleCreateWatch)
	mux.HandleFunc("POST /api/watches/check", s.handleCheckAllWatches)
	mux.HandleFunc("DELETE /api/watches/{id}", s.handleDeleteWatch)
	mux.HandleFunc("POST /api/watches/{id}/pause", s.handlePauseWatch)
	mux.HandleFunc("POST /api/watches/{id}/check", s.handleCheckWatch)

	mux.HandleFunc("POST /api/doctor", s.handleDoctor)
	mux.HandleFunc("GET /api/library", s.handleLibrary)
	mux.HandleFunc("GET /api/library/downloaded", s.handleLibraryDownloaded)
	mux.HandleFunc("POST /api/library/delete", s.handleDeleteLibrary)
	mux.HandleFunc("POST /api/library/delete-episode", s.handleDeleteLibraryEpisode)
	mux.HandleFunc("POST /api/open", s.handleOpenPath)
	mux.HandleFunc("GET /api/fs", s.handleFS)
	mux.HandleFunc("GET /api/img", s.handleImage)

	// SPA / static assets.
	mux.HandleFunc("GET /", s.handleStatic)

	s.mux = mux
}

// ---------------------------------------------------------------------------
// Snapshot / events
// ---------------------------------------------------------------------------

func (s *Server) snapshot() map[string]any {
	cur := s.settings.get()
	snap := map[string]any{
		"version":   s.version,
		"jobs":      s.mgr.list(),
		"watches":   s.watches.list(),
		"kpauth":    s.kpStatus(),
		"ffmpeg":    ffmpegStatus(),
		"settings":  cur,
		"network":   s.networkInfo(),
		"autostart": map[string]bool{"supported": AutostartSupported(), "enabled": AutostartEnabled()},
	}
	if cur.OutputPath != "" {
		if du, err := fsutil.DiskSpace(cur.OutputPath); err == nil {
			snap["disk"] = du
		}
	}
	return snap
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "version": s.version})
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.snapshot())
}

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	if _, ok := w.(http.Flusher); !ok {
		writeErr(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	rc := http.NewResponseController(w)
	ch := s.hub.subscribe()
	defer s.hub.unsubscribe(ch)

	// Initial full snapshot so a fresh client is immediately consistent. A write
	// error (slow/half-open client) ends the handler, releasing the goroutine
	// and the hub subscription instead of pinning them on a blocked Write.
	if err := s.writeSSE(rc, w, Event{Type: "snapshot", Data: s.snapshot()}); err != nil {
		return
	}

	heartbeat := time.NewTicker(25 * time.Second)
	defer heartbeat.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case <-heartbeat.C:
			if err := writeWithDeadline(rc, w, []byte(": ping\n\n")); err != nil {
				return
			}
		case ev, ok := <-ch:
			if !ok {
				return
			}
			if err := s.writeSSE(rc, w, ev); err != nil {
				return
			}
		}
	}
}

// writeSSE marshals ev and writes it as an SSE data frame under a write
// deadline, returning any error so the caller can tear the stream down.
func (s *Server) writeSSE(rc *http.ResponseController, w io.Writer, ev Event) error {
	data, err := json.Marshal(ev)
	if err != nil {
		return nil // a single unmarshalable event shouldn't kill the stream
	}
	return writeWithDeadline(rc, w, []byte(fmt.Sprintf("data: %s\n\n", data)))
}

// writeWithDeadline writes p with a bounded deadline and flushes, so a stuck
// client cannot pin the handler goroutine indefinitely.
func writeWithDeadline(rc *http.ResponseController, w io.Writer, p []byte) error {
	_ = rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
	if _, err := w.Write(p); err != nil {
		return err
	}
	return rc.Flush()
}

// ---------------------------------------------------------------------------
// FFmpeg / settings
// ---------------------------------------------------------------------------

func (s *Server) handleFFmpeg(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, ffmpegStatus())
}

func (s *Server) handleNetwork(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.networkInfo())
}

func (s *Server) handleDiskSpace(w http.ResponseWriter, r *http.Request) {
	p := strings.TrimSpace(r.URL.Query().Get("path"))
	if p == "" {
		p = s.settings.get().OutputPath
	}
	du, err := fsutil.DiskSpace(p)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, du)
}

func (s *Server) handleGetAutostart(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{
		"supported": AutostartSupported(),
		"enabled":   AutostartEnabled(),
	})
}

func (s *Server) handlePutAutostart(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Enabled bool `json:"enabled"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := SetAutostart(body.Enabled); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	st := map[string]bool{"supported": AutostartSupported(), "enabled": AutostartEnabled()}
	s.hub.broadcast(Event{Type: "autostart", Data: st})
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) handleDeps(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, depsView())
}

func (s *Server) handleDepsInstall(w http.ResponseWriter, r *http.Request) {
	// Downloading a static ffmpeg can take a while; run on a background context
	// so it isn't aborted if the request context is cancelled.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	err := s.tools.installFFmpeg(ctx)
	cancel()
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	// Let every connected client refresh its ffmpeg indicator.
	s.hub.broadcast(Event{Type: "ffmpeg", Data: ffmpegStatus()})
	writeJSON(w, http.StatusOK, depsView())
}

func (s *Server) handleUpdateCheck(w http.ResponseWriter, r *http.Request) {
	force := r.URL.Query().Get("force") == "1"
	// Detached from the request context on purpose. The UI fires this check the
	// moment SSE reconnects, and right after a self-update restart the very next
	// snapshot reloads the tab — which would cancel the in-flight GitHub call and
	// cache "context canceled" as if the release feed were unreachable. Its own
	// deadline still bounds the call.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
	defer cancel()
	writeJSON(w, http.StatusOK, s.updater.status(ctx, force))
}

func (s *Server) handleUpdateApply(w http.ResponseWriter, r *http.Request) {
	// Run on a background context with a generous timeout so a slow download
	// isn't aborted if the request context is cancelled mid-way. 10 minutes
	// accommodates a ~10 MB asset even on a very slow route (~20 KB/s).
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	version, err := s.updater.apply(ctx)
	cancel()
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	canRestart := s.restart != nil
	writeJSON(w, http.StatusOK, map[string]any{"updated": true, "version": version, "restarting": canRestart})
	if canRestart {
		// Restart shortly after the response is flushed so the browser tab can
		// reconnect to the new process on the same port.
		go func() {
			time.Sleep(800 * time.Millisecond)
			s.restart()
		}()
	}
}

func (s *Server) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.settings.get())
}

func (s *Server) handlePutSettings(w http.ResponseWriter, r *http.Request) {
	var in Settings
	if err := decodeJSON(w, r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	saved, err := s.settings.save(in)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.invalidateKPClient() // proxy may have changed → rebuild the client
	s.syncLANListener(saved.AllowLAN)
	s.hub.broadcast(Event{Type: "settings", Data: saved})
	s.hub.broadcast(Event{Type: "network", Data: s.networkInfo()})
	if saved.OutputPath != "" {
		if du, err := fsutil.DiskSpace(saved.OutputPath); err == nil {
			s.hub.broadcast(Event{Type: "disk", Data: du})
		}
	}
	writeJSON(w, http.StatusOK, saved)
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

func (s *Server) handlePreview(w http.ResponseWriter, r *http.Request) {
	var req RunRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	resp, err := s.preview(r.Context(), req)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

// StartRequest is the create-job payload: a RunRequest plus optional metadata
// seeded from a prior preview so the live view shows titles without re-fetching.
type StartRequest struct {
	RunRequest
	SeedTitle  string            `json:"seedTitle"`
	SeedPoster string            `json:"seedPoster"`
	SeedTitles map[string]string `json:"seedTitles"`
}

func (s *Server) handleListJobs(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.mgr.list())
}

func (s *Server) handleCreateJob(w http.ResponseWriter, r *http.Request) {
	var req StartRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	// Apply install-wide download preferences from settings.
	curSettings := s.settings.get()
	if req.WorkDir == "" {
		req.WorkDir = curSettings.WorkDir
	}
	cfg, err := buildRunConfig(req.RunRequest)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	cfg.RamBuffer = curSettings.RamBuffer
	cfg.RamBufferLimitMB = curSettings.RamBufferLimitMB
	cfg.CleanNaming = curSettings.CleanNaming
	cfg.ExternalSubtitles = curSettings.ExternalSubtitles
	if cfg.InputURL == "" {
		writeErr(w, http.StatusBadRequest, "a kino.watch URL is required")
		return
	}
	// ffmpeg is required for real downloads (not dry-run).
	if !cfg.DryRun {
		if _, lookErr := exec.LookPath(cfg.FFmpegPath); lookErr != nil {
			writeErr(w, http.StatusPreconditionFailed, "ffmpeg not found on PATH — install ffmpeg to download")
			return
		}
	}
	// The same download must not be queued twice: two engines on one output folder
	// overwrite each other's files, partial segments and state file. A double click
	// on Download, or coming back to a title whose download is still running, ends
	// up here — the existing card is the answer, so point at it instead of adding a
	// second one. Its id travels in the body so the UI can highlight it.
	s.createJobMu.Lock()
	defer s.createJobMu.Unlock()
	if dup, ok := s.mgr.findActiveDuplicate(cfg); ok {
		// The same verbatim string as the coverage guard below: the frontend
		// translates known error strings by exact match, and a dynamic message
		// here leaked raw English into localized UIs on the most common duplicate
		// (a double click). The card itself travels as jobId.
		writeJSON(w, http.StatusConflict, map[string]any{
			"error": "already in the queue",
			"jobId": dup.ID,
		})
		return
	}
	// The exact duplicate above is only half of it: asking for episodes 1-5 of a
	// series whose 1-10 are already downloading is a different signature and the
	// same five files. Drop whatever is already coming, so "queue the rest while
	// this runs" still works, and refuse outright when that leaves nothing — a
	// request for work that is already underway has no second copy to add.
	if covered, whole, owner, ok := s.mgr.queueCoverage(cfg); ok {
		conflict := func() {
			writeJSON(w, http.StatusConflict, map[string]any{
				"error": "already in the queue",
				"jobId": owner.ID,
			})
		}
		// An active job whose reach is unknown may take anything, so nothing can
		// be proven disjoint from it.
		if whole {
			conflict()
			return
		}
		if len(cfg.SelectedEpisodes) == 0 {
			// A season/episode expression (the Download page's Seasons/Episodes
			// fields). Its exact episodes are known only after resolve, but the
			// covered keys are explicit — so overlap is tested against the
			// expression itself. Seasons="2" while S1E1-E5 downloads overlaps
			// nothing and is a legitimate new run; an expression that reaches any
			// covered episode cannot be trimmed (there is no list to trim), so it
			// is refused and the user pointed at the existing card.
			for key := range covered {
				var season, episode int
				if _, err := fmt.Sscanf(key, "S%dE%d", &season, &episode); err != nil {
					continue
				}
				if cfg.SeasonSel.Matches(season) && cfg.EpisodeSel.Matches(episode) {
					conflict()
					return
				}
			}
		} else {
			remaining := cfg.SelectedEpisodes[:0:0]
			for _, k := range cfg.SelectedEpisodes {
				if !covered[epKey(k)] {
					remaining = append(remaining, k)
				}
			}
			if len(remaining) == 0 {
				conflict()
				return
			}
			cfg.SelectedEpisodes = remaining
		}
	}

	job := s.launchJob(cfg, req.SeedTitle, req.SeedPoster, req.SeedTitles, false)
	writeJSON(w, http.StatusAccepted, job.snapshot())
}

// launchJob creates a job from a resolved config plus seed metadata, registers
// it, and submits it to the scheduler. Shared by create and retry. Callers must
// validate cfg.InputURL and ffmpeg availability before calling. front=true puts
// the job at the head of the wait queue (per-episode retries jump the line).
func (s *Server) launchJob(cfg domain.RunConfig, title, poster string, seedTitles map[string]string, front bool) *Job {
	job := newJob(s.mgr.nextID(), cfg.InputURL, cfg)
	if title != "" {
		job.title = title
	}
	if poster != "" {
		job.posterURL = poster
	}
	job.seedTitles = seedTitles
	// Hand the job to the global scheduler: it dispatches immediately if a slot
	// is free (or the limit is unlimited), otherwise the job waits as "queued"
	// until a running download finishes. startFn (set in NewServer) launches the
	// run goroutine.
	s.mgr.submit(job, front)
	return job
}

// handleRetryJob re-runs a finished job IN PLACE (same card): the engine skips
// episodes already marked complete in the state store, so only the failed or
// never-started episodes are downloaded again. No new job is created.
func (s *Server) handleRetryJob(w http.ResponseWriter, r *http.Request) {
	src, ok := s.mgr.get(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "job not found")
		return
	}
	src.mu.Lock()
	running := !src.finished() && src.status != statusPaused
	cfg := src.cfg
	src.mu.Unlock()
	if running {
		writeErr(w, http.StatusConflict, "job is still running")
		return
	}
	if cfg.InputURL == "" {
		writeErr(w, http.StatusBadRequest, "this job cannot be retried")
		return
	}
	if !cfg.DryRun {
		if _, lookErr := exec.LookPath(cfg.FFmpegPath); lookErr != nil {
			writeErr(w, http.StatusPreconditionFailed, "ffmpeg not found on PATH — install ffmpeg to download")
			return
		}
	}
	if !s.mgr.rerunJob(r.PathValue("id")) {
		writeErr(w, http.StatusConflict, "job cannot be retried")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleRetryEpisode retries a single episode IN PLACE — no new job card. If the
// job is still running, the failed episode is re-queued live into the same run
// (its siblings keep downloading). If the job has finished, the whole job is
// re-run, which re-attempts every not-yet-completed episode (the engine skips
// the completed ones), so retrying several failed episodes never spawns a pile
// of new jobs.
func (s *Server) handleRetryEpisode(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Season  int `json:"season"`
		Episode int `json:"episode"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	src, ok := s.mgr.get(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "job not found")
		return
	}
	src.mu.Lock()
	live := src.status == statusRunning || src.status == statusResolving
	cfg := src.cfg
	src.mu.Unlock()
	if cfg.InputURL == "" {
		writeErr(w, http.StatusBadRequest, "this job cannot be retried")
		return
	}
	key := domain.EpisodeKey{Season: body.Season, Episode: body.Episode}

	if live {
		// Re-queue into the running engine — no new card.
		if !s.mgr.retryEpisodeLive(r.PathValue("id"), key) {
			writeErr(w, http.StatusConflict, "episode cannot be retried")
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	// Finished/paused/queued job → re-run it in place but scoped to JUST this
	// episode, so retrying one episode re-downloads only that one (not every
	// not-yet-completed episode). The card is reused — no new job is created.
	if !cfg.DryRun {
		if _, lookErr := exec.LookPath(cfg.FFmpegPath); lookErr != nil {
			writeErr(w, http.StatusPreconditionFailed, "ffmpeg not found on PATH — install ffmpeg to download")
			return
		}
	}
	if !s.mgr.rerunJobEpisode(r.PathValue("id"), key) {
		writeErr(w, http.StatusConflict, "episode cannot be retried")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handlePrioritizeEpisode promotes a single episode to the front of a running
// job's download queue, so it starts next instead of in selection order.
func (s *Server) handlePrioritizeEpisode(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Season  int `json:"season"`
		Episode int `json:"episode"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !s.mgr.prioritizeEpisode(r.PathValue("id"), domain.EpisodeKey{Season: body.Season, Episode: body.Episode}) {
		writeErr(w, http.StatusConflict, "episode cannot be prioritized — the job is not running")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handlePrioritizeJob moves a queued (not-yet-started) job to the front of the
// global download queue so it is dispatched before other waiting jobs.
func (s *Server) handlePrioritizeJob(w http.ResponseWriter, r *http.Request) {
	if !s.mgr.prioritizeJob(r.PathValue("id")) {
		writeErr(w, http.StatusConflict, "job cannot be prioritized — it is not waiting in the queue")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handlePauseJob pauses a whole download: a queued job is held out of dispatch, a
// running one is stopped with its partial progress preserved for a later resume.
func (s *Server) handlePauseJob(w http.ResponseWriter, r *http.Request) {
	if !s.mgr.pauseJob(r.PathValue("id")) {
		writeErr(w, http.StatusConflict, "job cannot be paused — it is already finished or paused")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleResumeJob resumes a paused download, continuing from where it stopped.
func (s *Server) handleResumeJob(w http.ResponseWriter, r *http.Request) {
	if !s.mgr.resumeJob(r.PathValue("id")) {
		writeErr(w, http.StatusConflict, "job cannot be resumed — it is not paused")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handlePauseEpisode holds a single not-yet-started episode of a running job.
func (s *Server) handlePauseEpisode(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Season  int `json:"season"`
		Episode int `json:"episode"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !s.mgr.pauseEpisode(r.PathValue("id"), domain.EpisodeKey{Season: body.Season, Episode: body.Episode}) {
		writeErr(w, http.StatusConflict, "episode cannot be paused — it is not waiting in this running job")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleCancelEpisode drops a single episode from a running job — its siblings
// keep downloading; the row settles as failed/"canceled" with a working Retry.
func (s *Server) handleCancelEpisode(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Season  int `json:"season"`
		Episode int `json:"episode"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !s.mgr.cancelEpisode(r.PathValue("id"), domain.EpisodeKey{Season: body.Season, Episode: body.Episode}) {
		writeErr(w, http.StatusConflict, "episode cannot be canceled — it is not active in this running job")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleResumeEpisode releases a paused episode back into its running job.
func (s *Server) handleResumeEpisode(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Season  int `json:"season"`
		Episode int `json:"episode"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !s.mgr.resumeEpisode(r.PathValue("id"), domain.EpisodeKey{Season: body.Season, Episode: body.Episode}) {
		writeErr(w, http.StatusConflict, "episode cannot be resumed — it is not paused")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleGetJob(w http.ResponseWriter, r *http.Request) {
	job, ok := s.mgr.get(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "job not found")
		return
	}
	writeJSON(w, http.StatusOK, job.snapshot())
}

func (s *Server) handleDeleteJob(w http.ResponseWriter, r *http.Request) {
	// "?purge=1" also deletes the partial download data the job was holding for
	// a resume. Opt-in: the UI asks first, because those files can be gigabytes.
	purge := r.URL.Query().Get("purge") == "1"
	removed, exists := s.mgr.remove(r.PathValue("id"), purge)
	if !exists {
		writeErr(w, http.StatusNotFound, "job not found")
		return
	}
	if !removed {
		writeErr(w, http.StatusConflict, "job is still running — cancel it first")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"removed": true})
}

// handleJobLeftovers reports how much partial download data removing this job's
// card would strand on disk, so the UI can offer to take it along.
func (s *Server) handleJobLeftovers(w http.ResponseWriter, r *http.Request) {
	view, ok := s.mgr.leftovers(r.PathValue("id"))
	if !ok {
		writeErr(w, http.StatusNotFound, "job not found")
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleClearJobs(w http.ResponseWriter, r *http.Request) {
	n := s.mgr.clearFinished()
	writeJSON(w, http.StatusOK, map[string]int{"removed": n})
}

func (s *Server) handleCancelJob(w http.ResponseWriter, r *http.Request) {
	if !s.mgr.cancelJob(r.PathValue("id")) {
		writeErr(w, http.StatusNotFound, "job not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"canceling": true})
}

func (s *Server) handleAudioAnswer(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Indices []int `json:"indices"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !s.mgr.answerAudio(r.PathValue("id"), body.Indices) {
		writeErr(w, http.StatusConflict, "no pending audio selection for this job")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---------------------------------------------------------------------------
// Doctor / library / fs / image
// ---------------------------------------------------------------------------

func (s *Server) handleDoctor(w http.ResponseWriter, r *http.Request) {
	var req DoctorRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.OutputDir == "" {
		req.OutputDir = s.settings.get().OutputPath
	}
	req.WorkDir = s.settings.get().WorkDir
	req.WorkDirBusy = s.mgr.hasActiveJobs()
	report, err := runDoctor(r.Context(), req, s.mgr.liveOutputPaths())
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, report)
}

func (s *Server) handleLibrary(w http.ResponseWriter, r *http.Request) {
	dirs := s.libraryDirs()
	resp := scanLibrary(dirs)
	// Downloads made before genres/type were recorded show a bare card. Recover
	// those fields from the API — but never on the request path: the scan itself
	// is a local directory walk that takes milliseconds, while kino.watch is
	// routinely unreachable without a VPN, and waiting on it turned Rescan into a
	// spinner that hung for minutes. The enrichment is written to the state files,
	// so the next scan serves it straight from disk.
	s.startMetadataBackfill(resp.Series)
	writeJSON(w, http.StatusOK, resp)
}

// startMetadataBackfill enriches old library entries out of band. Only one runs
// at a time; a scan arriving while one is in flight simply skips.
func (s *Server) startMetadataBackfill(series []LibrarySeries) {
	targets := needsMetadataBackfill(series)
	if len(targets) == 0 {
		return
	}
	if !s.backfilling.CompareAndSwap(false, true) {
		return
	}
	client, err := s.kpClient()
	if err != nil {
		s.backfilling.Store(false)
		return
	}
	go func() {
		defer s.backfilling.Store(false)
		// Bounded so an unreachable kino.watch can't leave this running forever.
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		backfillLibraryMetadata(ctx, targets, client)
	}()
}

// handleLibraryDownloaded reports which episodes of a kino.watch item are already
// downloaded, so the title card can mark them.
func (s *Server) handleLibraryDownloaded(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, http.StatusBadRequest, "id is required")
		return
	}
	writeJSON(w, http.StatusOK, downloadedForItem(s.libraryDirs(), id, r.URL.Query().Get("outputPath")))
}

func (s *Server) handleDeleteLibrary(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Dir string `json:"dir"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.Dir == "" {
		writeErr(w, http.StatusBadRequest, "dir is required")
		return
	}
	// Read before deleting: afterwards nothing says which title this was.
	series, known := readLibraryState(filepath.Join(body.Dir, stateFileName))
	kept, err := deleteLibrarySeries(body.Dir, s.libraryDirs())
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	if known {
		keys := make([]string, 0, len(series.Episodes))
		for _, ep := range series.Episodes {
			keys = append(keys, ep.Key)
		}
		s.skipDeleted(series, keys)
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true, "keptFiles": kept})
}

func (s *Server) handleDeleteLibraryEpisode(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Dir string `json:"dir"`
		Key string `json:"key"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.Dir == "" || body.Key == "" {
		writeErr(w, http.StatusBadRequest, "dir and key are required")
		return
	}
	series, known := readLibraryState(filepath.Join(body.Dir, stateFileName))
	if err := deleteLibraryEpisode(body.Dir, body.Key, s.libraryDirs()); err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	if known {
		s.skipDeleted(series, []string{body.Key})
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (s *Server) handleOpenPath(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path   string `json:"path"`
		Reveal bool   `json:"reveal"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.Path == "" {
		writeErr(w, http.StatusBadRequest, "path is required")
		return
	}
	if !s.openPathAllowed(body.Path) {
		writeErr(w, http.StatusForbidden, "path is outside the configured library/output folders")
		return
	}
	if _, err := os.Stat(body.Path); err != nil {
		writeErr(w, http.StatusNotFound, "file not found")
		return
	}
	if err := openInOS(body.Path, body.Reveal); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// openPathAllowed reports whether target lies inside one of the configured
// library/output folders or an active job's output path. This confines the
// /api/open endpoint to the directories the user actually downloads into, so it
// cannot be coaxed into opening or revealing arbitrary files on disk.
func (s *Server) openPathAllowed(target string) bool {
	abs, err := filepath.Abs(target)
	if err != nil {
		return false
	}
	abs = filepath.Clean(abs)

	roots := s.libraryDirs()
	roots = append(roots, s.mgr.outputPaths()...)
	for _, root := range roots {
		rabs, err := filepath.Abs(root)
		if err != nil {
			continue
		}
		rel, err := filepath.Rel(filepath.Clean(rabs), abs)
		if err != nil {
			continue
		}
		if rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))) {
			return true
		}
	}
	return false
}

// libraryDirs returns the set of directories to scan for downloads: the default
// output path plus any extra dirs the user configured.
func (s *Server) libraryDirs() []string {
	cfg := s.settings.get()
	seen := make(map[string]bool)
	var dirs []string
	add := func(d string) {
		if d == "" || seen[d] {
			return
		}
		seen[d] = true
		dirs = append(dirs, d)
	}
	add(cfg.OutputPath)
	for _, d := range cfg.LibraryDirs {
		add(d)
	}
	return dirs
}

func (s *Server) handleFS(w http.ResponseWriter, r *http.Request) {
	listing, err := listDir(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, listing)
}

func (s *Server) handleImage(w http.ResponseWriter, r *http.Request) {
	proxyImageCached(w, r, r.URL.Query().Get("u"), s.imgCache)
}

// ---------------------------------------------------------------------------
// Static SPA
// ---------------------------------------------------------------------------

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if s.static == nil {
		writeErr(w, http.StatusNotFound, "frontend not built")
		return
	}
	upath := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if upath == "" {
		upath = "index.html"
	}

	// Try the requested asset; on miss, fall back to index.html (SPA routing).
	f, err := s.static.Open(upath)
	if err != nil {
		s.serveIndex(w, r)
		return
	}
	stat, statErr := f.Stat()
	if statErr != nil || stat.IsDir() {
		f.Close()
		s.serveIndex(w, r)
		return
	}
	defer f.Close()

	setContentType(w, upath)
	if strings.HasPrefix(upath, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	if rs, ok := f.(io.ReadSeeker); ok {
		http.ServeContent(w, r, upath, stat.ModTime(), rs)
		return
	}
	_, _ = io.Copy(w, f)
}

func (s *Server) serveIndex(w http.ResponseWriter, r *http.Request) {
	f, err := s.static.Open("index.html")
	if err != nil {
		writeErr(w, http.StatusNotFound, "frontend not built — run `make web` (or build the web/ project)")
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	_, _ = io.Copy(w, f)
}

func setContentType(w http.ResponseWriter, name string) {
	switch {
	case strings.HasSuffix(name, ".html"):
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
	case strings.HasSuffix(name, ".js"):
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	case strings.HasSuffix(name, ".css"):
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	case strings.HasSuffix(name, ".svg"):
		w.Header().Set("Content-Type", "image/svg+xml")
	case strings.HasSuffix(name, ".json"):
		w.Header().Set("Content-Type", "application/json")
	case strings.HasSuffix(name, ".woff2"):
		w.Header().Set("Content-Type", "font/woff2")
	case strings.HasSuffix(name, ".png"):
		w.Header().Set("Content-Type", "image/png")
	case strings.HasSuffix(name, ".webp"):
		w.Header().Set("Content-Type", "image/webp")
	case strings.HasSuffix(name, ".ico"):
		w.Header().Set("Content-Type", "image/x-icon")
	}
}
