package gui

import (
	"context"
	"fmt"
	"os/exec"
	"slices"
	"sort"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/domain"
	"github.com/FenixUzb/kinowatch-desktop/internal/lib/fsutil"
	"github.com/FenixUzb/kinowatch-desktop/internal/lib/httpx"
	"github.com/FenixUzb/kinowatch-desktop/internal/services/kinopubapi"
)

const (
	defaultWatchIntervalMinutes = 180
	minWatchIntervalMinutes     = 15
	maxWatchIntervalMinutes     = 24 * 60
	watchStartupDelay           = 2 * time.Minute
	watchSpacing                = 2 * time.Second
)

// StartWatcher launches the background loop that checks followed series for new
// episodes. Called by main; tests construct a Server without it so nothing polls
// in the background.
func (s *Server) StartWatcher() {
	go s.watchLoop(context.Background())
}

func (s *Server) watchLoop(ctx context.Context) {
	timer := time.NewTimer(watchStartupDelay)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		s.checkAllWatches(ctx)
		timer.Reset(s.watchInterval())
	}
}

// watchInterval is the configured check interval, clamped to safe bounds.
func (s *Server) watchInterval() time.Duration {
	m := s.settings.get().WatchIntervalMinutes
	if m <= 0 {
		m = defaultWatchIntervalMinutes
	}
	if m < minWatchIntervalMinutes {
		m = minWatchIntervalMinutes
	}
	if m > maxWatchIntervalMinutes {
		m = maxWatchIntervalMinutes
	}
	return time.Duration(m) * time.Minute
}

// checkAllWatches checks every active watch in turn, spaced out in time.
func (s *Server) checkAllWatches(ctx context.Context) {
	if !s.watchSweepMu.TryLock() {
		return
	}
	defer s.watchSweepMu.Unlock()

	for i, w := range s.watches.list() {
		if w.Paused {
			continue
		}
		if i > 0 {
			select {
			case <-ctx.Done():
				return
			case <-time.After(watchSpacing):
			}
		}
		s.checkWatch(ctx, w.ID)
	}
}

// checkWatch asks kino.watch what episodes the followed title has now, and
// queues a download for the ones that are neither on disk nor already covered
// by a job card.
func (s *Server) checkWatch(ctx context.Context, id string) ([]string, error) {
	s.watchCheckMu.Lock()
	defer s.watchCheckMu.Unlock()

	w, ok := s.watches.get(id)
	if !ok {
		return nil, fmt.Errorf("not following this title")
	}

	queued, available, downloaded, err := s.findNew(ctx, w)
	now := time.Now()
	s.watches.update(id, func(cur *Watch) {
		cur.LastCheck = &now
		cur.Available = available
		cur.Downloaded = downloaded
		if err != nil {
			cur.LastError = err.Error()
			return
		}
		cur.LastError = ""
		if len(queued) > 0 {
			cur.LastFoundAt = &now
			cur.LastQueued = queued
		}
	})
	s.publishWatches()
	return queued, err
}

func (s *Server) findNewEpisodes(ctx context.Context, w Watch) (queued []string, available, downloaded int, err error) {
	client, cerr := s.kpClient()
	if client == nil {
		if cerr == nil {
			cerr = fmt.Errorf("not signed in to kino.watch")
		}
		return nil, 0, 0, cerr
	}
	item, ierr := client.Item(ctx, w.ID)
	if ierr != nil {
		return nil, 0, 0, ierr
	}

	have := make(map[string]bool)
	for _, d := range downloadedForItem(s.libraryDirs(), w.ID, w.Cfg.OutputPath).Episodes {
		if d.Exists {
			have[d.Key] = true
		}
	}
	downloaded = len(have)
	missing, titles, available := missingEpisodes(item, w, have, s.episodesOnCards(w.ID))
	for _, k := range missing {
		queued = append(queued, epKey(k))
	}
	if len(missing) == 0 {
		return nil, available, downloaded, nil
	}

	cfg := w.Cfg
	cfg.SelectedEpisodes = missing
	cfg.RetryOnly = nil
	if cfg.InputURL == "" {
		cfg.InputURL = httpx.CanonicalSiteURL(w.URL)
	}
	curSettings := s.settings.get()
	if cfg.OutputPath == "" {
		cfg.OutputPath = curSettings.OutputPath
	}
	if cfg.WorkDir == "" {
		cfg.WorkDir = curSettings.WorkDir
	}
	if cfg.ProxyURL == "" {
		cfg.ProxyURL = curSettings.Proxy
	}
	cfg.RamBuffer = curSettings.RamBuffer
	cfg.RamBufferLimitMB = curSettings.RamBufferLimitMB
	cfg.CleanNaming = curSettings.CleanNaming
	cfg.ExternalSubtitles = curSettings.ExternalSubtitles

	// Guard against filling up the output volume automatically.
	if du, derr := fsutil.DiskSpace(cfg.OutputPath); derr == nil && du.FreeBytes < 1<<30 {
		return nil, available, downloaded, fmt.Errorf("мало места на диске (< 1 ГБ свободно в %s)", cfg.OutputPath)
	}

	if !cfg.DryRun {
		if _, lookErr := exec.LookPath(cfg.FFmpegPath); lookErr != nil {
			return nil, available, downloaded, fmt.Errorf("ffmpeg not found on PATH — install ffmpeg to download")
		}
	}
	title := w.Title
	if title == "" {
		title = item.Title
	}
	poster := w.PosterURL
	if poster == "" {
		poster = item.Posters.Best()
	}
	s.launchJob(cfg, title, poster, titles, false)
	if curSettings.DesktopNotifications {
		sendDesktopNotification(
			"kino.watch — Новые серии",
			fmt.Sprintf("%s: найдено новых серий — %d", title, len(missing)),
		)
	}
	return queued, available, downloaded, nil
}

// missingEpisodes picks the episodes of a followed title that should be
// downloaded now: everything kino.watch offers within the watch's seasons, minus
// what is already on disk (have) and what a card in the queue already covers
// (onCards).
func missingEpisodes(item kinopubapi.Item, w Watch, have, onCards map[string]bool) (missing []domain.EpisodeKey, titles map[string]string, available int) {
	titles = make(map[string]string)
	skipped := make(map[string]bool, len(w.Skipped))
	for _, k := range w.Skipped {
		skipped[k] = true
	}
	for _, season := range item.Seasons {
		if !w.followsSeason(season.Number) {
			continue
		}
		for _, e := range season.Episodes {
			if len(e.Files) == 0 {
				continue
			}
			available++
			k := domain.EpisodeKey{Season: season.Number, Episode: e.Number}
			ks := epKey(k)
			if e.Title != "" {
				titles[ks] = e.Title
			}
			if have[ks] || onCards[ks] || skipped[ks] {
				continue
			}
			missing = append(missing, k)
		}
	}
	sort.Slice(missing, func(i, j int) bool {
		if missing[i].Season != missing[j].Season {
			return missing[i].Season < missing[j].Season
		}
		return missing[i].Episode < missing[j].Episode
	})
	return missing, titles, available
}

func (s *Server) episodesOnCards(itemID string) map[string]bool {
	return s.mgr.claimedEpisodes(func(url string) bool {
		return kinopubapi.ItemIDFromURL(url) == itemID
	})
}

func watchFromRequest(cfg domain.RunConfig, seasons []int, title, poster string) (Watch, error) {
	cfg.InputURL = httpx.CanonicalSiteURL(cfg.InputURL)
	id := kinopubapi.ItemIDFromURL(cfg.InputURL)
	if id == "" {
		return Watch{}, fmt.Errorf("a kino.watch title URL is required")
	}
	cfg.SelectedEpisodes = nil
	cfg.RetryOnly = nil
	cfg.ForceRedownload = false
	seen := make(map[int]bool)
	var uniq []int
	for _, n := range seasons {
		if n > 0 && !seen[n] {
			seen[n] = true
			uniq = append(uniq, n)
		}
	}
	sort.Ints(uniq)
	return Watch{
		ID:        id,
		URL:       cfg.InputURL,
		Title:     title,
		PosterURL: poster,
		Seasons:   uniq,
		Cfg:       cfg,
		CreatedAt: time.Now(),
	}, nil
}

// skipDeleted tells a followed title that these episodes were deleted on purpose.
func (s *Server) skipDeleted(series LibrarySeries, keys []string) {
	changed := false
	for _, w := range s.watches.list() {
		if !seriesMatchesItem(series, w.ID) {
			continue
		}
		s.watches.update(w.ID, func(cur *Watch) {
			for _, k := range keys {
				if !slices.Contains(cur.Skipped, k) {
					cur.Skipped = append(cur.Skipped, k)
					changed = true
				}
			}
		})
	}
	if changed {
		s.publishWatches()
	}
}

func (s *Server) publishWatches() {
	s.hub.broadcast(Event{Type: "watches", Data: s.watches.list()})
}
