package outputlayout

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/FenixUzb/kinowatch-desktop/internal/domain"
)

func TestCleanLayout_MovieAndSeries(t *testing.T) {
	root := t.TempDir()
	l := NewClean(domain.ContainerMKV)

	movie := domain.Series{ID: "101", Title: "Унесённые призраками / Spirited Away", Type: "movie", Year: 2001}
	moviePath, err := l.EpisodePath(root, movie, domain.Episode{
		Key:     domain.EpisodeKey{Series: "101", Season: 1, Episode: 1},
		Quality: "1080p",
	})
	if err != nil {
		t.Fatal(err)
	}
	wantMovie := filepath.Join(root, "Унесённые призраками (2001)", "Унесённые призраками (2001) [1080p].mkv")
	if moviePath != wantMovie {
		t.Errorf("moviePath = %q, want %q", moviePath, wantMovie)
	}

	serial := domain.Series{ID: "202", Title: "Атака титанов / Attack on Titan", Type: "serial", Year: 2013}
	epPath, err := l.EpisodePath(root, serial, domain.Episode{
		Key:     domain.EpisodeKey{Series: "202", Season: 1, Episode: 2},
		Title:   "Тот день",
		Quality: "1080p",
	})
	if err != nil {
		t.Fatal(err)
	}
	wantEp := filepath.Join(root, "Атака титанов", "Season 01", "S01E02 - Тот день [1080p].mkv")
	if epPath != wantEp {
		t.Errorf("epPath = %q, want %q", epPath, wantEp)
	}
}

func TestCleanLayout_CollisionAddsID(t *testing.T) {
	root := t.TempDir()
	l := NewClean(domain.ContainerMKV)

	otherDir := filepath.Join(root, "Дюна (2021)")
	if err := os.MkdirAll(otherDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(otherDir, ".kinopub-state.json"), []byte(`{"series":"999"}`), 0o644); err != nil {
		t.Fatal(err)
	}

	got := l.SeriesDir(root, domain.Series{ID: "1000", Title: "Дюна", Type: "movie", Year: 2021})
	if !strings.HasSuffix(got, "[kp-1000]") {
		t.Errorf("expected collision disambiguation with [kp-1000], got %q", got)
	}
}

// A folder of the same name that somebody else filled must not be taken over;
// one with only our unfinished work is ours to continue.
func TestCleanLayout_LeavesForeignFolderAlone(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "Show", "Season 01")
	if err := os.MkdirAll(filepath.Join(dir, "S01E01.mkv.ts.hls-tmp"), 0o755); err != nil {
		t.Fatal(err)
	}
	series := domain.Series{ID: "5", Title: "Show", Type: "serial"}
	l := NewClean(domain.ContainerMKV)
	if got := l.SeriesDir(root, series); got != filepath.Join(root, "Show") {
		t.Errorf("unfinished work not continued: %q", got)
	}
	if err := os.WriteFile(filepath.Join(dir, "S01E01.mkv"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := l.SeriesDir(root, series); got != filepath.Join(root, "Show") {
		t.Errorf("the folder changed mid-run: %q", got)
	}
	if got := NewClean(domain.ContainerMKV).SeriesDir(root, series); !strings.HasSuffix(got, "[kp-5]") {
		t.Errorf("took over a foreign folder: %q", got)
	}
}
