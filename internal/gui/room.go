package gui

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"sync"
	"time"
)

// Watching together on the home network: everyone in the room sees the same
// episode at the same second. The server keeps only what is playing and where;
// each device loads the video itself. A play, pause, seek or episode change by
// anyone replaces the state, and the others hear of it through a long poll.
//
// With ?host=<paired device> the calls go to that device's room instead.

const roomMemberTTL = 45 * time.Second

type roomState struct {
	Rev int64 `json:"rev"`
	// OpenRev moves only when another title or episode starts, so that closing a
	// player is not undone by the next pause somewhere else.
	OpenRev  int64   `json:"openRev"`
	By       string  `json:"by"`
	ID       string  `json:"id"`
	Season   int     `json:"season"`
	Episode  int     `json:"episode"`
	Title    string  `json:"title"`
	Type     string  `json:"type"`
	Paused   bool    `json:"paused"`
	Position float64 `json:"position"` // now, as of this answer
	Rate     float64 `json:"rate"`
}

type roomMember struct {
	name string
	seen time.Time
}

type room struct {
	mu      sync.Mutex
	st      roomState
	at      time.Time // when st.Position was true
	members map[string]roomMember
	wake    chan struct{}
}

// newRoom counts from the clock: after a restart the numbers must be higher than
// those the other devices remember, or they would take the new room for old news.
func newRoom() *room {
	start := time.Now().UnixMilli()
	return &room{
		st:      roomState{Rev: start, OpenRev: start},
		members: map[string]roomMember{},
		wake:    make(chan struct{}),
	}
}

type roomView struct {
	roomState
	Members []string `json:"members"`
}

func (m *room) viewLocked() roomView {
	v := roomView{roomState: m.st, Members: []string{}}
	if v.ID != "" && !v.Paused {
		v.Position += time.Since(m.at).Seconds() * v.Rate
	}
	for _, p := range m.members {
		v.Members = append(v.Members, p.name)
	}
	slices.Sort(v.Members)
	return v
}

func (m *room) changedLocked() {
	close(m.wake)
	m.wake = make(chan struct{})
}

// touchLocked keeps the member and drops those that went away without leaving.
func (m *room) touchLocked(id, name string) {
	for k, p := range m.members {
		if time.Since(p.seen) > roomMemberTTL {
			delete(m.members, k)
			m.st.Rev++
		}
	}
	if len(m.members) == 0 { // an abandoned film must not greet the next visitor
		m.st = roomState{Rev: m.st.Rev, OpenRev: m.st.OpenRev}
	}
	if id != "" {
		if _, known := m.members[id]; !known { // the others see who came
			m.st.Rev++
			m.changedLocked()
		}
		m.members[id] = roomMember{name: name, seen: time.Now()}
	}
}

func (m *room) set(member, name string, in roomState) roomView {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.touchLocked(member, name)
	in.Rev, in.OpenRev, in.By = m.st.Rev+1, m.st.OpenRev, member
	if in.Rate < 0.25 || in.Rate > 4 {
		in.Rate = 1
	}
	if in.ID != m.st.ID || in.Season != m.st.Season || in.Episode != m.st.Episode {
		in.OpenRev++
	}
	in.Position = max(in.Position, 0)
	m.st, m.at = in, time.Now()
	m.changedLocked()
	return m.viewLocked()
}

func (m *room) leave(member string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, known := m.members[member]; known {
		delete(m.members, member)
		m.st.Rev++
	}
	m.touchLocked("", "")
	m.changedLocked()
}

// wait answers at once when the state is not the one the caller knows.
func (m *room) wait(ctx context.Context, member, name string, since int64, wait time.Duration) roomView {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.touchLocked(member, name)
	deadline := time.After(wait)
	for m.st.Rev == since {
		wake := m.wake
		m.mu.Unlock()
		done := false
		select {
		case <-wake:
		case <-deadline:
			done = true
		case <-ctx.Done():
			done = true
		}
		m.mu.Lock()
		if done {
			break
		}
	}
	return m.viewLocked()
}

func (s *Server) handleRoom(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if host := q.Get("host"); host != "" {
		q.Del("host")
		target := "/api/room"
		if len(q) > 0 {
			target += "?" + url.Values(q).Encode()
		}
		var buf bytes.Buffer
		if _, err := buf.ReadFrom(http.MaxBytesReader(w, r.Body, maxRequestBody)); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		s.relay(w, r, host, r.Method, target, buf.Bytes())
		return
	}
	member, name := q.Get("member"), q.Get("name")
	if len(member) < 4 || len(member) > 80 || len(name) > 120 {
		writeErr(w, http.StatusBadRequest, "who is asking?")
		return
	}
	switch r.Method {
	case http.MethodPost:
		var in roomState
		defer r.Body.Close()
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequestBody)).Decode(&in); err != nil || !isNumericID(in.ID) {
			writeErr(w, http.StatusBadRequest, "bad room state")
			return
		}
		writeJSON(w, http.StatusOK, s.room.set(member, name, in))
	case http.MethodDelete:
		s.room.leave(member)
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	default:
		since, err := strconv.ParseInt(q.Get("since"), 10, 64) // not an int: that is 32 bits on many TVs
		if err != nil {
			since = -1
		}
		writeJSON(w, http.StatusOK, s.room.wait(r.Context(), member, name, since, waitParam(r)))
	}
}
