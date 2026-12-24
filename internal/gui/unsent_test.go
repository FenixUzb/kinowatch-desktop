package gui

import (
	"errors"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/FenixUzb/kinowatch-desktop/internal/services/kinopubapi"
)

func TestUnsentMarksSurviveARestartAndKeepTheNewest(t *testing.T) {
	path := filepath.Join(t.TempDir(), "unsent.json")
	u := newUnsentMarks(path, nil)
	old := unsentMark{ID: "7", Season: 1, Episode: 2, Time: 100}
	u.put(old)
	u.put(unsentMark{ID: "7", Season: 1, Episode: 2, Time: 200})
	// A sender that delivered the old value must not drop the newer one.
	u.forget(old.key(), &old)
	got, ok := newUnsentMarks(path, nil).get("7", 1, 2)
	if !ok || got.Time != 200 {
		t.Fatalf("after restart: %+v %v", got, ok)
	}
	u.clear()
	if _, ok := newUnsentMarks(path, nil).get("7", 1, 2); ok {
		t.Fatal("cleared mark came back")
	}
}

func TestOnlyOutagesAreWorthWaitingFor(t *testing.T) {
	for err, want := range map[error]bool{
		errors.New("dial tcp: no route to host"):                  true,
		fmt.Errorf("x: %w", &kinopubapi.StatusError{Status: 503}): true,
		fmt.Errorf("x: %w", &kinopubapi.StatusError{Status: 404}): false,
		fmt.Errorf("x: %w", kinopubapi.ErrNotAuthenticated):       false,
	} {
		if transientError(err) != want {
			t.Errorf("transientError(%v) = %v", err, !want)
		}
	}
}
