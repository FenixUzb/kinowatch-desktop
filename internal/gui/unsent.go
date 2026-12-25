package gui

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/services/kinopubapi"
)

// A watch position that could not be sent because the network or the service was
// down. It is kept (also across restarts), handed back as the resume point, and
// sent once kino.watch answers again.
type unsentMark struct {
	ID      string `json:"id"`
	Season  int    `json:"season"`
	Episode int    `json:"episode"`
	Time    int    `json:"time"`
}

func (m unsentMark) key() string {
	return m.ID + ":" + strconv.Itoa(m.Season) + ":" + strconv.Itoa(m.Episode)
}

const (
	unsentRetry = 30 * time.Second
	unsentMax   = 200
)

type unsentMarks struct {
	mu    sync.Mutex
	path  string // empty: memory only
	marks map[string]unsentMark
	timer *time.Timer
	send  func()
}

func newUnsentMarks(path string, send func()) *unsentMarks {
	u := &unsentMarks{path: path, marks: map[string]unsentMark{}, send: send}
	if path != "" {
		if data, err := os.ReadFile(path); err == nil {
			_ = json.Unmarshal(data, &u.marks)
		}
	}
	u.mu.Lock()
	u.scheduleLocked()
	u.mu.Unlock()
	return u
}

func unsentPath() string {
	dir, err := configDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "unsent-marks.json")
}

func (u *unsentMarks) scheduleLocked() {
	if len(u.marks) == 0 || u.timer != nil || u.send == nil {
		return
	}
	u.timer = time.AfterFunc(unsentRetry, func() {
		u.send()
		u.mu.Lock()
		u.timer = nil
		u.scheduleLocked()
		u.mu.Unlock()
	})
}

func (u *unsentMarks) saveLocked() {
	if u.path == "" {
		return
	}
	if len(u.marks) == 0 {
		_ = os.Remove(u.path)
		return
	}
	data, err := json.Marshal(u.marks)
	if err != nil || os.MkdirAll(filepath.Dir(u.path), 0o700) != nil {
		return
	}
	_ = os.WriteFile(u.path, data, 0o600)
}

func (u *unsentMarks) put(m unsentMark) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if _, ok := u.marks[m.key()]; !ok && len(u.marks) >= unsentMax {
		return
	}
	u.marks[m.key()] = m
	u.saveLocked()
	u.scheduleLocked()
}

// forget drops the mark for this episode; only is non-nil to keep a newer one.
func (u *unsentMarks) forget(key string, only *unsentMark) {
	u.mu.Lock()
	defer u.mu.Unlock()
	cur, ok := u.marks[key]
	if !ok || (only != nil && cur != *only) {
		return
	}
	delete(u.marks, key)
	u.saveLocked()
}

func (u *unsentMarks) get(id string, season, episode int) (unsentMark, bool) {
	u.mu.Lock()
	defer u.mu.Unlock()
	m, ok := u.marks[unsentMark{ID: id, Season: season, Episode: episode}.key()]
	return m, ok
}

func (u *unsentMarks) all() []unsentMark {
	u.mu.Lock()
	defer u.mu.Unlock()
	out := make([]unsentMark, 0, len(u.marks))
	for _, m := range u.marks {
		out = append(out, m)
	}
	return out
}

func (u *unsentMarks) clear() {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.marks = map[string]unsentMark{}
	u.saveLocked()
}

// transientError: worth waiting for, as opposed to a refusal.
func transientError(err error) bool {
	if errors.Is(err, kinopubapi.ErrRefreshRejected) || errors.Is(err, kinopubapi.ErrNotAuthenticated) {
		return false
	}
	var status *kinopubapi.StatusError
	if errors.As(err, &status) {
		return status.Status >= 500 || status.Status == http.StatusTooManyRequests
	}
	return true
}

// sendUnsentMarks delivers the queued positions, unless another device has
// watched further in the meantime.
func (s *Server) sendUnsentMarks() {
	client, err := s.kpClient()
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	for _, m := range s.unsent.all() {
		m := m
		item, err := client.Item(ctx, m.ID)
		if err == nil {
			seen, done := rawWatching(item, m.Season, m.Episode)
			if !done && seen <= m.Time+5 {
				err = client.MarkTime(ctx, m.ID, m.Episode, m.Season, m.Time)
				if err == nil {
					s.forgetProgressCaches(m.ID)
				}
			}
		}
		if err != nil && transientError(err) {
			return
		}
		s.unsent.forget(m.key(), &m)
	}
}

func (s *Server) forgetProgressCaches(id string) {
	s.apiCache.invalidatePrefix("history:")
	s.apiCache.invalidatePrefix("watching:")
	s.apiCache.invalidatePrefix("item:" + id)
	s.apiCache.invalidatePrefix("series:")
}
