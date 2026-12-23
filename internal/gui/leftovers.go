package gui

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/FenixUzb/kinowatch-desktop/internal/domain"
	"github.com/FenixUzb/kinowatch-desktop/internal/lib/fsutil"
	"github.com/FenixUzb/kinowatch-desktop/internal/services/kinopubapi"
)

// LeftoverView reports the partial download data a job is still holding on
// disk, so the UI can say what removing its card would throw away.
type LeftoverView struct {
	Bytes int64 `json:"bytes"`
	Items int   `json:"items"`
	// Conflict marks the data as shared with another job that can still resume
	// it (same series, same episodes). Removing the card then leaves the files
	// alone — they are that job's resume data, not litter.
	Conflict bool `json:"conflict"`
}

// episodeStem is the filename prefix the engine derives every path for an
// episode from: "S01E02" for "S01E02.mkv", "S01E02.mkv.ts.hls-tmp", etc.
func episodeStem(season, episode int) string {
	return fmt.Sprintf("S%02dE%02d", season, episode)
}

var (
	// tempNameRe splits a partial file's name into the final file's name, the
	// path hash the work folder adds, and the kind of partial data it holds.
	tempNameRe = regexp.MustCompile(`(?i)^(.+\.(?:mkv|mp4))(-[0-9a-f]{8})?((?:\.ts)?\.hls-tmp|\.tmp|\.raw)$`)
	episodeRe  = regexp.MustCompile(`^S\d{2,}E\d{2,}`)
)

// stemOwned reports whether the final file called name is one of the wanted
// episodes. A movie file carries its title instead of an episode number, so it
// counts as the title's first (only) episode.
func stemOwned(name string, stems map[string]bool) bool {
	if stem := episodeRe.FindString(name); stem != "" {
		return stems[stem]
	}
	return stems[episodeStem(1, 1)] || stems[episodeStem(0, 1)] || stems[episodeStem(0, 0)] || stems[episodeStem(1, 0)]
}

// jobTempPaths lists the partial-download files a job left inside seriesDir.
func jobTempPaths(seriesDir string, stems map[string]bool) []string {
	return jobTempPathsIn(seriesDir, "", stems)
}

// jobTempPathsIn lists partial-download files under seriesDir and (when set)
// the global workDir matching this job's episode stems.
func jobTempPathsIn(seriesDir, workDir string, stems map[string]bool) []string {
	if len(stems) == 0 {
		return nil
	}
	var paths []string
	if seriesDir != "" {
		_ = filepath.WalkDir(seriesDir, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil // unreadable or missing: nothing to report
			}
			m := tempNameRe.FindStringSubmatch(d.Name())
			if m == nil {
				return nil
			}
			if stemOwned(m[1], stems) {
				paths = append(paths, path)
			}
			if d.IsDir() {
				return fs.SkipDir // counted whole; no need to walk the segments
			}
			return nil
		})
	}
	if workDir == "" {
		return paths
	}
	entries, err := os.ReadDir(workDir)
	if err != nil {
		return paths
	}
	for _, d := range entries {
		m := tempNameRe.FindStringSubmatch(d.Name())
		if m == nil || !stemOwned(m[1], stems) {
			continue
		}
		if seriesDir != "" {
			// Every title shares this folder, and "S01E02.mkv" is a name all
			// series have. The hash of the final path tells them apart.
			if !workFileOf(workDir, seriesDir, m[1], m[3], d.Name()) {
				continue
			}
		} else if !episodeRe.MatchString(m[1]) {
			continue // a movie named after another title: no way to tell whose it is
		}
		paths = append(paths, filepath.Join(workDir, d.Name()))
	}
	return paths
}

// workFileOf reports whether the work-folder entry is what the engine names the
// partial data of seriesDir's file base, directly inside it or in a season folder.
func workFileOf(workDir, seriesDir, base, suffix, entry string) bool {
	parents := []string{seriesDir}
	if subs, err := os.ReadDir(seriesDir); err == nil {
		for _, sub := range subs {
			if sub.IsDir() {
				parents = append(parents, filepath.Join(seriesDir, sub.Name()))
			}
		}
	}
	var season int
	if n, _ := fmt.Sscanf(base, "S%dE", &season); n == 1 {
		parents = append(parents, filepath.Join(seriesDir, fmt.Sprintf("Season %02d", season)))
	}
	for _, parent := range parents {
		if filepath.Base(fsutil.WorkPath(workDir, filepath.Join(parent, base), suffix)) == entry {
			return true
		}
	}
	return false
}

// pathSize sums the bytes at path, walking it when it is a directory (an
// .hls-tmp folder holds one file per downloaded segment).
func pathSize(path string) int64 {
	var total int64
	_ = filepath.WalkDir(path, func(_ string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, statErr := d.Info(); statErr == nil {
			total += info.Size()
		}
		return nil
	})
	return total
}

// jobScope is everything needed to locate a job's partial files: where they
// live and which episodes they may belong to.
type jobScope struct {
	dir     string
	workDir string
	stems   map[string]bool
}

// scopeOf resolves where a job's partial files live and which episodes they may
// belong to. Caller must not hold j.mu.
func scopeOf(j *Job) jobScope {
	j.mu.Lock()
	dir, outputPath, workDir, url := j.seriesDir, j.outputPath, j.cfg.WorkDir, j.url
	stems := make(map[string]bool, len(j.episodes))
	for _, ev := range j.episodes {
		// A completed episode has no partial data left, and its finished file
		// must never be mistaken for litter.
		if ev.State != epCompleted {
			stems[episodeStem(ev.Season, ev.Episode)] = true
		}
	}
	j.mu.Unlock()

	if dir == "" {
		// A card persisted before the engine started reporting its folder. The
		// display title can't stand in for it (a job started from a search result
		// carries a short title while the folder holds the full one), so go by the
		// item id recorded in the state file the download left behind. The result
		// is cached back onto the job: leftovers/purgeConflict/purgeTemp all call
		// scopeOf, and each walk over a large (or network-mounted) library is paid
		// once per job instead of once per call.
		if dir = seriesDirByItem(outputPath, url); dir != "" {
			j.mu.Lock()
			if j.seriesDir == "" {
				j.seriesDir = dir
			}
			j.mu.Unlock()
		}
	}
	return jobScope{dir: dir, workDir: workDir, stems: stems}
}

// seriesDirByItem finds the folder a job downloaded into by matching the
// kino.watch item it points at against the state files under the output root.
// Returns "" when nothing matches — a run that never resolved may not have
// written a state file at all.
//
// It walks the state files directly instead of going through scanLibrary: the
// library scan deliberately skips metadata-only state files (zero completed
// episodes — not a download the user has), but for locating a job's partial
// data such a file is exactly the trace an old-version run that paused before
// its first completion left next to its multi-gigabyte .hls-tmp segments.
func seriesDirByItem(outputPath, url string) string {
	if outputPath == "" || url == "" {
		return ""
	}
	itemID := kinopubapi.ItemIDFromURL(url)
	if itemID == "" {
		return ""
	}
	var found string
	_ = filepath.WalkDir(outputPath, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if path != outputPath && strings.HasPrefix(d.Name(), ".") {
				return fs.SkipDir
			}
			return nil
		}
		if d.Name() != stateFileName {
			return nil
		}
		data, rerr := os.ReadFile(path)
		if rerr != nil {
			return nil
		}
		var state domain.DownloadState
		if json.Unmarshal(data, &state) != nil {
			return nil
		}
		matches := string(state.Series) == itemID
		if !matches && state.Metadata != nil && state.Metadata.InputURL != "" {
			matches = kinopubapi.ItemIDFromURL(state.Metadata.InputURL) == itemID
		}
		if matches {
			found = filepath.Dir(path)
			return fs.SkipAll
		}
		return nil
	})
	return found
}

// leftovers reports what removing this job's card would leave behind (or take
// with it). Returns false if the job is unknown.
func (m *JobManager) leftovers(id string) (LeftoverView, bool) {
	j, ok := m.get(id)
	if !ok {
		return LeftoverView{}, false
	}
	sc := scopeOf(j)
	paths := jobTempPathsIn(sc.dir, sc.workDir, sc.stems)
	if len(paths) == 0 {
		return LeftoverView{}, true
	}
	view := LeftoverView{Items: len(paths), Conflict: m.purgeConflict(id, sc.dir, sc.workDir, sc.stems)}
	for _, p := range paths {
		view.Bytes += pathSize(p)
	}
	return view, true
}

func (m *JobManager) purgeConflict(exceptID, dir, workDir string, stems map[string]bool) bool {
	if dir == "" && workDir == "" {
		return false
	}
	m.mu.RLock()
	others := make([]*Job, 0, len(m.jobs))
	for id, j := range m.jobs {
		if id != exceptID {
			others = append(others, j)
		}
	}
	m.mu.RUnlock()

	for _, j := range others {
		j.mu.Lock()
		// A failed job is not done: it keeps a Retry button, and these very files
		// are what the retry would resume from.
		done := isFinishedStatus(j.status)
		j.mu.Unlock()
		if done {
			continue
		}
		sc := scopeOf(j)
		sameDir := dir != "" && sc.dir == dir
		sameWork := workDir != "" && sc.workDir == workDir
		if !sameDir && !sameWork {
			continue
		}
		for stem := range sc.stems {
			if stems[stem] {
				return true
			}
		}
	}
	return false
}

func (m *JobManager) purgeTemp(j *Job) (freed int64, failed int) {
	sc := scopeOf(j)
	if m.purgeConflict(j.id, sc.dir, sc.workDir, sc.stems) {
		return 0, 0
	}
	for _, p := range jobTempPathsIn(sc.dir, sc.workDir, sc.stems) {
		size := pathSize(p)
		if err := os.RemoveAll(p); err != nil {
			failed++
			continue
		}
		freed += size
	}
	// A title that never finished anything leaves only empty folders now.
	// os.Remove refuses a folder that still has something in it.
	if sc.dir != "" {
		if subs, err := os.ReadDir(sc.dir); err == nil {
			for _, sub := range subs {
				if sub.IsDir() {
					_ = os.Remove(filepath.Join(sc.dir, sub.Name()))
				}
			}
		}
		_ = os.Remove(sc.dir)
	}
	return freed, failed
}
