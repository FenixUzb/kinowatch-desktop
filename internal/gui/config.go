package gui

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/app/kinopub"
	"github.com/FenixUzb/kinowatch-desktop/internal/domain"
	"github.com/FenixUzb/kinowatch-desktop/internal/lib/fsutil"
	"github.com/FenixUzb/kinowatch-desktop/internal/lib/httpx"
)

// defaultUserAgent matches the CLI: Cloudflare's cf_clearance is bound to the
// UA that solved the challenge, so we default to a realistic Safari UA.
const defaultUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15"

// Network and CPU work have separate budgets. Two episode workers allow the
// next download to overlap ffmpeg muxing; the shared CDN limiter admits only
// one downloading episode and tunes its fragment concurrency from throughput.
// A second job may use an otherwise idle pipe under the same admission gate.
// Manual retries go to the front of the queue without bypassing its job limit.
// Session exhaustion pauses all CDN requests for at least a minute (or longer
// Retry-After), then restarts conservatively and measures its way back up.
const (
	episodeConcurrency   = 2
	episodeRetries       = 5
	maxActiveDownloads   = 1
	maxAdaptiveDownloads = 2

	admissionPoll          = 2 * time.Second
	admissionWindowSamples = 15
	admissionIdleShare     = 0.6
)

// ExtraServer describes a user-configured additional video or link source:
//   - "stremio": Stremio Addon Protocol server (manifest.json + /stream/{type}/{id}.json)
//   - "jellyfin": Jellyfin / Emby home media server (Items lookup + direct/HLS stream)
//   - "web": external web page template with placeholders ({kp}, {imdb}, {imdb_num}, {title}, {original}, {year}, {season}, {episode})
type ExtraServer struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Type    string `json:"type"`
	URL     string `json:"url"`
	APIKey  string `json:"apiKey,omitempty"`
	Enabled bool   `json:"enabled"`
}

// Settings holds user-configurable GUI defaults persisted between sessions.
type Settings struct {
	OutputPath string `json:"outputPath"`
	// WorkDir keeps intermediate download files (.ts, .tmp, .hls-tmp) outside
	// the output/media library while downloads run. Empty = next to the output file.
	WorkDir              string        `json:"workDir"`
	Quality              string        `json:"quality"`
	Container            string        `json:"container"`
	Proxy                string        `json:"proxy"`
	Verbosity            string        `json:"verbosity"`
	Theme                string        `json:"theme"`
	WatchIntervalMinutes int           `json:"watchIntervalMinutes"`
	RamBuffer            bool          `json:"ramBuffer"`
	RamBufferLimitMB     int           `json:"ramBufferLimitMb"`
	CleanNaming          bool          `json:"cleanNaming"`
	ExternalSubtitles    bool          `json:"externalSubtitles"`
	DesktopNotifications bool          `json:"desktopNotifications"`
	AllowLAN             bool          `json:"allowLan"`
	LibraryDirs          []string      `json:"libraryDirs"`
	ExtraServers         []ExtraServer `json:"extraServers,omitempty"`
}

func defaultSettings() Settings {
	home, _ := os.UserHomeDir()
	out := ""
	if home != "" {
		out = filepath.Join(home, "Downloads", "kinopub")
	}
	return Settings{
		OutputPath:           out,
		WorkDir:              "",
		Quality:              "1080p",
		Container:            "mkv",
		Verbosity:            "normal",
		Theme:                "auto",
		WatchIntervalMinutes: defaultWatchIntervalMinutes,
		RamBuffer:            true,
		RamBufferLimitMB:     6144,
		CleanNaming:          true,
		ExternalSubtitles:    false,
		DesktopNotifications: true,
		AllowLAN:             false,
		LibraryDirs:          nil,
	}
}

func clampRamLimitMB(mb int) int {
	if mb <= 0 {
		return 2048
	}
	if mb < 256 {
		return 256
	}
	if mb > 16384 {
		return 16384
	}
	return mb
}

func normalizeThemeSetting(v string) string {
	switch v {
	case "auto", "light", "dark":
		return v
	default:
		return "auto"
	}
}

// settingsStore persists Settings as JSON next to the encrypted credentials.
type settingsStore struct {
	mu   sync.RWMutex
	cur  Settings
	path string
}

func newSettingsStore() *settingsStore {
	s := &settingsStore{cur: defaultSettings()}
	if dir, err := configDir(); err == nil {
		s.path = filepath.Join(dir, "gui.json")
		s.load()
	}
	return s
}

func configDir() (string, error) {
	if xdg := os.Getenv("XDG_CONFIG_HOME"); xdg != "" {
		return filepath.Join(xdg, "kinopub"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".config", "kinopub"), nil
}

func (s *settingsStore) load() {
	data, err := os.ReadFile(s.path)
	if err != nil {
		return
	}
	var loaded Settings
	if err := json.Unmarshal(data, &loaded); err != nil {
		return
	}
	// Merge over defaults so new fields keep sensible values.
	merged := defaultSettings()
	if loaded.OutputPath != "" {
		merged.OutputPath = loaded.OutputPath
	}
	// WorkDir and boolean toggles are preserved only when present in JSON so
	// configs from older versions inherit sensible defaults.
	var rawMap map[string]json.RawMessage
	if json.Unmarshal(data, &rawMap) == nil {
		if _, ok := rawMap["workDir"]; ok {
			merged.WorkDir = strings.TrimSpace(loaded.WorkDir)
		}
		if _, ok := rawMap["ramBuffer"]; ok {
			merged.RamBuffer = loaded.RamBuffer
		}
		if _, ok := rawMap["cleanNaming"]; ok {
			merged.CleanNaming = loaded.CleanNaming
		}
		if _, ok := rawMap["externalSubtitles"]; ok {
			merged.ExternalSubtitles = loaded.ExternalSubtitles
		}
		if _, ok := rawMap["desktopNotifications"]; ok {
			merged.DesktopNotifications = loaded.DesktopNotifications
		}
		if _, ok := rawMap["allowLan"]; ok {
			merged.AllowLAN = loaded.AllowLAN
		}
	}
	if loaded.RamBufferLimitMB > 0 {
		merged.RamBufferLimitMB = clampRamLimitMB(loaded.RamBufferLimitMB)
	}
	if loaded.Quality != "" {
		merged.Quality = loaded.Quality
	}
	if loaded.Container != "" {
		merged.Container = loaded.Container
	}
	merged.Proxy = loaded.Proxy
	if loaded.Verbosity != "" {
		merged.Verbosity = loaded.Verbosity
	}
	if loaded.Theme != "" {
		merged.Theme = normalizeThemeSetting(loaded.Theme)
	}
	if loaded.WatchIntervalMinutes > 0 {
		merged.WatchIntervalMinutes = clampWatchInterval(loaded.WatchIntervalMinutes)
	}
	merged.LibraryDirs = loaded.LibraryDirs
	merged.ExtraServers = normalizeExtraServers(loaded.ExtraServers)
	s.cur = merged
}

func clampWatchInterval(m int) int {
	if m <= 0 {
		return defaultWatchIntervalMinutes
	}
	if m < minWatchIntervalMinutes {
		return minWatchIntervalMinutes
	}
	if m > maxWatchIntervalMinutes {
		return maxWatchIntervalMinutes
	}
	return m
}

func (s *settingsStore) get() Settings {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneSettings(s.cur)
}

func (s *settingsStore) save(in Settings) (Settings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	// Validate / clamp.
	if in.Container != "mp4" {
		in.Container = "mkv"
	}
	in.WorkDir = strings.TrimSpace(in.WorkDir)
	in.Theme = normalizeThemeSetting(in.Theme)
	in.WatchIntervalMinutes = clampWatchInterval(in.WatchIntervalMinutes)
	in.RamBufferLimitMB = clampRamLimitMB(in.RamBufferLimitMB)
	in.ExtraServers = normalizeExtraServers(in.ExtraServers)
	in = cloneSettings(in)
	if s.path == "" {
		s.cur = in
		return cloneSettings(s.cur), nil
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return cloneSettings(s.cur), err
	}
	data, err := json.MarshalIndent(in, "", "  ")
	if err != nil {
		return cloneSettings(s.cur), err
	}
	if err := fsutil.AtomicWrite(s.path, data, 0600); err != nil {
		return cloneSettings(s.cur), err
	}
	s.cur = in
	return cloneSettings(s.cur), nil
}

// AudioSpecDTO is one exact audio-track selection rule sent by the GUI picker:
// keep a track that contains every Require token and none of the Forbid tokens.
type AudioSpecDTO struct {
	Require []string            `json:"require"`
	Forbid  []string            `json:"forbid"`
	Source  *domain.AudioSource `json:"source,omitempty"`
}

// RunRequest is the JSON body the UI sends to start a download or run a preview.
type RunRequest struct {
	URL        string `json:"url"`
	OutputPath string `json:"outputPath"`
	// WorkDir for this run; the server fills it from saved settings when empty.
	WorkDir   string `json:"workDir"`
	Quality   string `json:"quality"`
	Container string `json:"container"`
	Proxy     string `json:"proxy"`
	Seasons   string `json:"seasons"`
	Episodes  string `json:"episodes"`
	// EpisodeKeys is an explicit per-episode selection from the series browser,
	// each formatted "S{season}E{episode}". When present it overrides Seasons /
	// Episodes so the exact picked set downloads.
	EpisodeKeys []string `json:"episodeKeys"`
	Audio       string   `json:"audio"`
	// AudioSpecs is an exact audio-track selection from the GUI picker. When
	// present it supersedes Audio: each spec keeps tracks containing all Require
	// tokens and none of the Forbid tokens, which precisely separates codec
	// variants of one voiceover (plain stereo vs. its AC3 5.1 sibling).
	AudioSpecs []AudioSpecDTO `json:"audioSpecs"`
	AudioMenu  bool           `json:"audioMenu"`
	Force      bool           `json:"force"`
	DryRun     bool           `json:"dryRun"`
	FFmpegArgs string         `json:"ffmpegArgs"`
	FFmpegPath string         `json:"ffmpegPath"`
	UserAgent  string         `json:"userAgent"`
	Verbosity  string         `json:"verbosity"`
}

// buildRunConfig translates a RunRequest into a validated domain.RunConfig.
func buildRunConfig(req RunRequest) (domain.RunConfig, error) {
	cont := domain.ContainerMKV
	if req.Container == "mp4" {
		cont = domain.ContainerMP4
	}

	verb := domain.VerbosityNormal
	switch req.Verbosity {
	case "quiet":
		verb = domain.VerbosityQuiet
	case "verbose":
		verb = domain.VerbosityVerbose
	}

	seasonSel, err := kinopub.ParseSelection(req.Seasons)
	if err != nil {
		return domain.RunConfig{}, err
	}
	episodeSel, err := kinopub.ParseSelection(req.Episodes)
	if err != nil {
		return domain.RunConfig{}, err
	}
	selectedEpisodes, err := parseEpisodeKeys(req.EpisodeKeys)
	if err != nil {
		return domain.RunConfig{}, err
	}
	audioPref, err := kinopub.ParseAudioPreference(req.Audio)
	if err != nil {
		return domain.RunConfig{}, err
	}
	// An exact picker selection supersedes the substring filter.
	for _, s := range req.AudioSpecs {
		if len(s.Require) == 0 && s.Source == nil {
			continue
		}
		audioPref.Specs = append(audioPref.Specs, domain.AudioSpec{Require: s.Require, Forbid: s.Forbid, Source: s.Source})
	}

	ua := strings.TrimSpace(req.UserAgent)
	if ua == "" {
		ua = defaultUserAgent
	}

	var extraFFmpeg []string
	if req.FFmpegArgs != "" {
		extraFFmpeg = splitShellArgs(req.FFmpegArgs)
		if err := validateFFmpegArgs(extraFFmpeg); err != nil {
			return domain.RunConfig{}, err
		}
	}

	cfg := domain.RunConfig{
		// A pasted link may still use the old domain; both resolve, but the
		// queue should show one consistent (current) form.
		InputURL:       httpx.CanonicalSiteURL(req.URL),
		OutputPath:     req.OutputPath,
		WorkDir:        strings.TrimSpace(req.WorkDir),
		MaxConcurrency: episodeConcurrency,
		MaxRetries:     episodeRetries,
		// MinIntervalMS stays 0: a fixed delay before every request only slows
		// each episode down, and a real 429 is answered by retry-with-backoff,
		// which adapts to the server instead of guessing ahead of it.
		ProxyURL:         req.Proxy,
		Quality:          domain.Quality(req.Quality),
		Verbosity:        verb,
		FFmpegPath:       req.FFmpegPath,
		Container:        cont,
		ForceRedownload:  req.Force,
		SeasonSel:        seasonSel,
		EpisodeSel:       episodeSel,
		SelectedEpisodes: selectedEpisodes,
		DryRun:           req.DryRun,
		UserAgent:        ua,
		FFmpegExtraArgs:  extraFFmpeg,
		AudioPref:        audioPref,
		AudioMenu:        req.AudioMenu,
		UseAPI:           true,
	}

	kinopub.ApplyDefaults(&cfg)
	if err := kinopub.ValidateConfig(&cfg); err != nil {
		return domain.RunConfig{}, err
	}
	if cfg.AudioMenuTimeout == 0 {
		cfg.AudioMenuTimeout = 90 * time.Second
	}
	return cfg, nil
}

// parseEpisodeKeys parses "S{season}E{episode}" keys (as produced by the series
// browser) into domain.EpisodeKey values. Unparseable keys are an error.
func parseEpisodeKeys(keys []string) ([]domain.EpisodeKey, error) {
	if len(keys) == 0 {
		return nil, nil
	}
	out := make([]domain.EpisodeKey, 0, len(keys))
	for _, k := range keys {
		var season, episode int
		if _, err := fmt.Sscanf(strings.TrimSpace(k), "S%dE%d", &season, &episode); err != nil {
			return nil, fmt.Errorf("invalid episode key %q", k)
		}
		out = append(out, domain.EpisodeKey{Season: season, Episode: episode})
	}
	return out, nil
}

// splitShellArgs splits a string into args respecting simple single/double
// quoting (mirrors the CLI helper for --ffmpeg-args).
func splitShellArgs(s string) []string {
	var args []string
	var cur []rune
	inSingle, inDouble := false, false
	flush := func() {
		if len(cur) > 0 {
			args = append(args, string(cur))
			cur = cur[:0]
		}
	}
	for _, r := range s {
		switch {
		case r == '\'' && !inDouble:
			inSingle = !inSingle
		case r == '"' && !inSingle:
			inDouble = !inDouble
		case (r == ' ' || r == '\t') && !inSingle && !inDouble:
			flush()
		default:
			cur = append(cur, r)
		}
	}
	flush()
	return args
}

func cloneSettings(s Settings) Settings {
	s.LibraryDirs = append([]string(nil), s.LibraryDirs...)
	if s.ExtraServers != nil {
		s.ExtraServers = append([]ExtraServer(nil), s.ExtraServers...)
	}
	return s
}
