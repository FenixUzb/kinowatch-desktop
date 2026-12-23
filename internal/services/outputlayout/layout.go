// Package outputlayout derives filesystem paths for episode output and ensures
// the required directory structure exists.
package outputlayout

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/FenixUzb/kinowatch-desktop/internal/domain"
	"github.com/FenixUzb/kinowatch-desktop/internal/lib/fsutil"
)

// Layout implements domain.OutputLayout.
type Layout struct {
	ext   string // file extension including the leading dot, e.g. ".mkv"
	clean bool   // TV/DLNA-friendly naming when true

	// dirs remembers the folder chosen for each title. SeriesDir runs once per
	// path lookup, and its answer must not change halfway through a run: between
	// a finished file landing in the folder and its state record being written,
	// the folder looks like one holding somebody else's files.
	mu   sync.Mutex
	dirs map[string]string
}

// New creates a Layout for the given container format using the classic naming.
func New(container domain.Container) *Layout {
	return newLayout(container, false)
}

// NewClean creates a Layout with TV/DLNA-friendly folder and file naming:
//   - Movies:  <root>/<Title (Year)>/<Title (Year)> [1080p].<ext>
//   - Series:  <root>/<Title>/Season 01/S01E01 - <Episode Title> [1080p].<ext>
//
// Folders of the same title (including legacy [kp-ID] folders) are reused; a
// folder holding files the app did not put there is never taken over.
func NewClean(container domain.Container) *Layout {
	return newLayout(container, true)
}

func newLayout(container domain.Container, clean bool) *Layout {
	ext := ".mkv"
	if container == domain.ContainerMP4 {
		ext = ".mp4"
	}
	return &Layout{ext: ext, clean: clean}
}

var genericEpisodeRe = regexp.MustCompile(`(?i)^(episode|эпизод|серия|выпуск)\s*#?\s*\d+\s*$`)

func isMovieType(typ string) bool {
	t := strings.ToLower(strings.TrimSpace(typ))
	if t == "" {
		return false
	}
	if strings.Contains(t, "serial") || strings.Contains(t, "show") {
		return false
	}
	return true
}

func primaryTitle(full string) string {
	if i := strings.Index(full, " / "); i > 0 {
		if ru := strings.TrimSpace(full[:i]); ru != "" {
			return ru
		}
	}
	return strings.TrimSpace(full)
}

func truncateRunes(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:max]))
}

// EpisodePath builds the full output path for an episode or movie.
func (l *Layout) EpisodePath(root string, series domain.Series, ep domain.Episode) (string, error) {
	if l.clean {
		return l.cleanEpisodePath(root, series, ep), nil
	}

	seasonDir := fmt.Sprintf("Season %02d", ep.Key.Season)
	suffix := ""
	if ep.Quality != "" {
		suffix = "-" + fsutil.SanitizeComponent(ep.Quality, "optimal")
	}
	filename := fmt.Sprintf("S%02dE%02d%s%s", ep.Key.Season, ep.Key.Episode, suffix, l.ext)
	return filepath.Join(l.SeriesDir(root, series), seasonDir, filename), nil
}

func (l *Layout) cleanEpisodePath(root string, series domain.Series, ep domain.Episode) string {
	dir := l.SeriesDir(root, series)
	qTag := ""
	if ep.Quality != "" && !strings.EqualFold(ep.Quality, "optimal") {
		qTag = " [" + fsutil.SanitizeComponent(ep.Quality, "optimal") + "]"
	}

	if isMovieType(series.Type) && ep.Key.Season <= 1 && ep.Key.Episode <= 1 {
		base := l.cleanBaseTitle(series)
		return filepath.Join(dir, base+qTag+l.ext)
	}

	seasonDir := fmt.Sprintf("Season %02d", ep.Key.Season)
	stem := fmt.Sprintf("S%02dE%02d", ep.Key.Season, ep.Key.Episode)
	epTitle := strings.TrimSpace(ep.Title)
	if epTitle != "" && !genericEpisodeRe.MatchString(epTitle) {
		epTitle = primaryTitle(epTitle)
		epTitle = fsutil.SanitizeComponent(truncateRunes(epTitle, 72), "")
		if epTitle != "" && epTitle != "unnamed" {
			stem += " - " + epTitle
		}
	}
	return filepath.Join(dir, seasonDir, stem+qTag+l.ext)
}

func (l *Layout) cleanBaseTitle(series domain.Series) string {
	fallback := fmt.Sprintf("series_%s", series.ID)
	name := primaryTitle(series.Title)
	if name == "" {
		name = fallback
	}
	if isMovieType(series.Type) && series.Year > 0 {
		yearStr := fmt.Sprintf("(%d)", series.Year)
		if !strings.Contains(name, yearStr) {
			name = fmt.Sprintf("%s %s", name, yearStr)
		}
	}
	return fsutil.SanitizeComponent(name, fallback)
}

// EnsureDirs creates all directories in the path up to and including the
// directory containing the file at path.
func (l *Layout) EnsureDirs(path string) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return fmt.Errorf("%w: %s", domain.ErrOutputDirUnwritable, err.Error())
	}
	return nil
}

// SeriesDir resolves the output folder for a title, reusing existing folders
// that belong to the same catalog ID and disambiguating namesake titles only
// when a collision with another ID actually exists.
func (l *Layout) SeriesDir(root string, series domain.Series) string {
	if !l.clean {
		return l.resolveSeriesDir(root, series)
	}
	key := root + "\x00" + string(series.ID) + "\x00" + series.Title
	l.mu.Lock()
	defer l.mu.Unlock()
	if dir, ok := l.dirs[key]; ok {
		return dir
	}
	dir := l.resolveSeriesDir(root, series)
	if l.dirs == nil {
		l.dirs = make(map[string]string)
	}
	l.dirs[key] = dir
	return dir
}

func (l *Layout) resolveSeriesDir(root string, series domain.Series) string {
	fullTitle := fsutil.SanitizeComponent(series.Title, fmt.Sprintf("series_%s", series.ID))
	idTag := " [kp-" + fsutil.SanitizeComponent(string(series.ID), "unknown") + "]"
	uniqueFull := filepath.Join(root, fullTitle+idTag)

	if !l.clean {
		if _, err := os.Stat(uniqueFull); err == nil {
			return uniqueFull
		}
		legacy := filepath.Join(root, fullTitle)
		if dirBelongsTo(legacy, series.ID) {
			return legacy
		}
		return uniqueFull
	}

	// Clean naming: keep existing legacy downloads in place so episodes aren't split.
	if _, err := os.Stat(uniqueFull); err == nil {
		return uniqueFull
	}
	legacyFull := filepath.Join(root, fullTitle)
	if dirBelongsTo(legacyFull, series.ID) {
		return legacyFull
	}

	cleanName := l.cleanBaseTitle(series)
	cleanDir := filepath.Join(root, cleanName)
	if _, err := os.Stat(cleanDir); os.IsNotExist(err) {
		return cleanDir
	}
	// The folder exists: reuse it when it belongs to this title, or when nothing
	// but our own unfinished work is inside. Anything else is somebody's files —
	// a namesake downloaded by another program, say — and mixing ours in would
	// put them at the mercy of the library's delete button.
	if owner, hasState := readDirSeriesID(cleanDir); hasState {
		if owner == series.ID {
			return cleanDir
		}
	} else if !hasForeignFiles(cleanDir) {
		return cleanDir
	}
	return filepath.Join(root, cleanName+idTag)
}

// hasForeignFiles reports whether dir holds anything besides the traces an
// unfinished download leaves behind. An unreadable folder counts as foreign.
func hasForeignFiles(dir string) bool {
	foreign := false
	err := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		name := strings.ToLower(d.Name())
		if d.IsDir() {
			if strings.HasSuffix(name, ".hls-tmp") {
				return filepath.SkipDir
			}
			return nil
		}
		switch {
		case name == ".poster-cover.jpg", name == "desktop.ini", name == "thumbs.db":
		case strings.HasSuffix(name, ".mkv.tmp"), strings.HasSuffix(name, ".mp4.tmp"),
			strings.HasSuffix(name, ".mkv.raw"), strings.HasSuffix(name, ".mp4.raw"):
		default:
			foreign = true
			return filepath.SkipAll
		}
		return nil
	})
	return foreign || err != nil
}

func dirBelongsTo(dir string, id domain.SeriesID) bool {
	owner, ok := readDirSeriesID(dir)
	return ok && owner == id
}

func readDirSeriesID(dir string) (domain.SeriesID, bool) {
	data, err := os.ReadFile(filepath.Join(dir, ".kinopub-state.json"))
	if err != nil {
		return "", false
	}
	var state struct {
		Series domain.SeriesID `json:"series"`
	}
	if json.Unmarshal(data, &state) != nil || state.Series == "" {
		return "", false
	}
	return state.Series, true
}
