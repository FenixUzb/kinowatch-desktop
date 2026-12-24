package gui

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// homeDevice is a TV as its neighbours see it: the keyed listener.
func homeDevice(t *testing.T) (*Server, *httptest.Server) {
	t.Helper()
	s := newTestServer(t)
	s.remoteOnly = true
	s.allowLAN.Store(true)
	srv := httptest.NewServer(requireLANKey(lanKey(), onlyRemote(s.Handler())))
	t.Cleanup(srv.Close)
	return s, srv
}

func ask(t *testing.T, h http.Handler, method, target, body string) (int, map[string]any) {
	t.Helper()
	r := httptest.NewRequest(method, target, strings.NewReader(body))
	r.Host = "127.0.0.1"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

func TestTVListenerServesOnlyTheRemote(t *testing.T) {
	_, srv := homeDevice(t)
	get := func(path, key string) int {
		r, _ := http.NewRequest(http.MethodGet, srv.URL+path, nil)
		if key != "" {
			r.AddCookie(&http.Cookie{Name: lanCookie, Value: key})
		}
		resp, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	for path, want := range map[string]int{"/": 200, "/api/remote/state": 200, "/api/settings": 404, "/api/state": 404,
		"/api/remote/access": 404, "/api/remote/poll": 404, "/api/devices": 404, "/api/hls": 404} {
		if got := get(path, lanKey()); got != want {
			t.Errorf("%s with the key: HTTP %d, want %d", path, got, want)
		}
		if got := get(path, ""); got != http.StatusUnauthorized {
			t.Errorf("%s without the key: HTTP %d", path, got)
		}
	}
	if got := get("/api/remote/hello", ""); got != http.StatusOK {
		t.Errorf("hello: HTTP %d", got)
	}
}

func TestPairThenOpenOnTheTV(t *testing.T) {
	tv, srv := homeDevice(t)
	pc := newTestServer(t)
	pc.devices = &deviceStore{path: filepath.Join(t.TempDir(), "devices.json")}
	addr := strings.TrimPrefix(srv.URL, "http://")

	pair := func(code string) int {
		got, _ := ask(t, pc.Handler(), http.MethodPost, "/api/devices/pair", `{"addr":"`+addr+`","code":"`+code+`"}`)
		return got
	}
	if pair("000000") != http.StatusForbidden {
		t.Fatal("paired without a code on the TV")
	}
	code := tv.remote.newCode()
	if pair(code) != http.StatusOK {
		t.Fatal("the right code was refused")
	}

	open := `{"addr":"` + addr + `","id":"42","season":2,"episode":3,"position":61.5}`
	if got, _ := ask(t, pc.Handler(), http.MethodPost, "/api/devices/open", open); got != http.StatusConflict {
		t.Fatalf("the TV app is closed, yet: HTTP %d", got)
	}
	_, seq := tv.remote.poll(context.Background(), -1, 0)
	got := make(chan []remoteCommand, 1)
	go func() {
		cmds, _ := tv.remote.poll(context.Background(), seq, 5*time.Second)
		got <- cmds
	}()
	if code, out := ask(t, pc.Handler(), http.MethodPost, "/api/devices/open", open); code != http.StatusOK {
		t.Fatalf("open: HTTP %d %v", code, out)
	}
	cmds := <-got
	if len(cmds) != 1 || cmds[0].Type != "open" || cmds[0].ID != "42" || cmds[0].Episode != 3 || cmds[0].Position != 61.5 {
		t.Fatalf("commands = %+v", cmds)
	}
	// Reading on from there brings nothing twice.
	if cmds, _ := tv.remote.poll(context.Background(), cmds[0].Seq, 0); len(cmds) != 0 {
		t.Fatalf("repeated %+v", cmds)
	}
}

func TestPairCodeRunsOutOfGuesses(t *testing.T) {
	h := newRemoteHub()
	code := h.newCode()
	for range pairAttempts {
		if h.checkCode("wrong!") {
			t.Fatal("accepted")
		}
	}
	if h.checkCode(code) {
		t.Fatal("the code outlived its guesses")
	}
}

func TestDeviceAddrStaysAtHome(t *testing.T) {
	for in, want := range map[string]string{
		"192.168.1.20": "192.168.1.20:8766", " http://10.0.0.5:8767/?key=x ": "10.0.0.5:8767",
		"8.8.8.8": "", "example.com": "", "192.168.1.20:22": "", "169.254.169.254": "",
	} {
		if got, err := deviceAddr(in); got != want || (err == nil) != (want != "") {
			t.Errorf("deviceAddr(%q) = %q, %v", in, got, err)
		}
	}
}

func TestRoomKeepsEveryoneAtTheSameSecond(t *testing.T) {
	m := newRoom()
	first := m.set("aaaa", "ПК", roomState{ID: "42", Season: 1, Episode: 1, Position: 100, Rate: 1})
	joined := m.wait(context.Background(), "bbbb", "ТВ", first.Rev, 5*time.Second)
	if len(joined.Members) != 2 || joined.Rev == first.Rev {
		t.Fatalf("nobody noticed the guest: %+v", joined)
	}
	got := make(chan roomView, 1)
	go func() { got <- m.wait(context.Background(), "bbbb", "ТВ", joined.Rev, 5*time.Second) }()
	time.Sleep(60 * time.Millisecond)
	m.set("aaaa", "ПК", roomState{ID: "42", Season: 1, Episode: 1, Position: 300, Paused: true, Rate: 1})
	v := <-got
	if v.Position != 300 || !v.Paused || v.By != "aaaa" || len(v.Members) != 2 {
		t.Fatalf("guest sees %+v", v)
	}
	if v.OpenRev != first.OpenRev {
		t.Fatal("a pause looked like another episode")
	}
	next := m.set("bbbb", "ТВ", roomState{ID: "42", Season: 1, Episode: 2, Rate: 1})
	if next.OpenRev == first.OpenRev {
		t.Fatal("another episode went unnoticed")
	}
	time.Sleep(120 * time.Millisecond)
	if v := m.wait(context.Background(), "aaaa", "ПК", -1, 0); v.Position < 0.1 || v.Position > 2 {
		t.Fatalf("a playing room stands at %v", v.Position)
	}
	m.leave("aaaa")
	m.leave("bbbb")
	if v := m.wait(context.Background(), "cccc", "X", -1, 0); v.ID != "" {
		t.Fatalf("an empty room still plays %+v", v)
	}
}

func TestRoomOfAnotherDevice(t *testing.T) {
	tv, srv := homeDevice(t)
	pc := newTestServer(t)
	addr := strings.TrimPrefix(srv.URL, "http://")
	pc.devices = &deviceStore{list: []pairedDevice{{Addr: addr, Key: lanKey()}}}
	code, out := ask(t, pc.Handler(), http.MethodPost, "/api/room?member=pcpc&name=PC&host="+addr, `{"id":"7","position":5,"paused":true,"rate":1}`)
	if code != http.StatusOK || out["id"] != "7" {
		t.Fatalf("HTTP %d %v", code, out)
	}
	if v := tv.room.wait(context.Background(), "tvtv", "TV", -1, 0); v.ID != "7" || v.Position != 5 {
		t.Fatalf("the TV's room has %+v", v)
	}
	if code, _ := ask(t, pc.Handler(), http.MethodGet, "/api/room?member=pcpc&host=192.168.1.9:8766", ""); code != http.StatusNotFound {
		t.Fatalf("an unknown host: HTTP %d", code)
	}
}

func TestRoomAfterARestartIsNewerThanBefore(t *testing.T) {
	old := newRoom()
	for range 30 {
		old.set("aaaa", "ПК", roomState{ID: "42"})
	}
	time.Sleep(50 * time.Millisecond)
	fresh := newRoom().wait(context.Background(), "aaaa", "ПК", old.st.Rev, 0)
	if fresh.Rev <= old.st.Rev || fresh.OpenRev <= old.st.OpenRev {
		t.Fatalf("the restarted room looks old: %d after %d", fresh.Rev, old.st.Rev)
	}
}
