package gui

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/lib/fsutil"
)

// Devices on the home network.
//
// The TV app plays on its own; what other devices need is a way in. Its core
// opens a second, keyed listener (lan.go) that serves one small page, the phone
// remote, and the few calls that page makes. The app itself long-polls for
// commands and reports what is playing.
//
// Another KinoWatch gets the same key by typing the six digits the device shows,
// and can then send it a title or join its room (room.go).

//go:embed remote.html
var remotePage []byte

const (
	remotePollMax    = 25 * time.Second
	remoteCommandTTL = 15 * time.Second
	remotePlayerTTL  = 7 * time.Second
	pairCodeTTL      = 10 * time.Minute
	pairAttempts     = 5
)

type remoteCommand struct {
	Seq      int64   `json:"seq"`
	Type     string  `json:"type"`
	ID       string  `json:"id,omitempty"`
	Season   int     `json:"season,omitempty"`
	Episode  int     `json:"episode,omitempty"`
	Position float64 `json:"position,omitempty"` // seek: where; skip: by how much
	Value    string  `json:"value,omitempty"`    // audio, sub: the track
	at       time.Time
}

var remoteCommands = []string{"open", "toggle", "play", "pause", "seek", "skip", "next", "prev", "audio", "sub", "stop"}

type remoteTrack struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Selected bool   `json:"selected"`
}

type remotePlayer struct {
	Active   bool          `json:"active"`
	ID       string        `json:"id"`
	Season   int           `json:"season"`
	Episode  int           `json:"episode"`
	Title    string        `json:"title"`
	Subtitle string        `json:"subtitle"`
	Paused   bool          `json:"paused"`
	Position float64       `json:"position"`
	Duration float64       `json:"duration"`
	HasPrev  bool          `json:"hasPrev"`
	HasNext  bool          `json:"hasNext"`
	Audios   []remoteTrack `json:"audios"`
	Subs     []remoteTrack `json:"subs"`
}

type remoteHub struct {
	mu       sync.Mutex
	seq      int64
	cmds     []remoteCommand
	wake     chan struct{} // closed and replaced when a command arrives
	waiting  int
	polled   time.Time
	player   remotePlayer
	playerAt time.Time

	code      string
	codeUntil time.Time
	tries     int
}

func newRemoteHub() *remoteHub { return &remoteHub{wake: make(chan struct{})} }

// connectedLocked: the app polls all the time while it is on screen.
func (h *remoteHub) connectedLocked() bool {
	return h.waiting > 0 || time.Since(h.polled) < 5*time.Second
}

func (h *remoteHub) push(c remoteCommand) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.connectedLocked() {
		return false
	}
	h.seq++
	c.Seq, c.at = h.seq, time.Now()
	h.cmds = append(h.cmds, c)
	if len(h.cmds) > 50 {
		h.cmds = slices.Delete(h.cmds, 0, len(h.cmds)-50)
	}
	close(h.wake)
	h.wake = make(chan struct{})
	return true
}

// poll waits for commands newer than after. A negative after asks only where the
// numbering stands, so a freshly opened app does not replay old commands.
func (h *remoteHub) poll(ctx context.Context, after int64, wait time.Duration) ([]remoteCommand, int64) {
	h.mu.Lock()
	h.waiting++
	defer func() {
		h.waiting--
		h.polled = time.Now()
		h.mu.Unlock()
	}()
	if after < 0 || after > h.seq { // or the server has restarted
		return nil, h.seq
	}
	deadline := time.After(wait)
	for {
		var out []remoteCommand
		for _, c := range h.cmds {
			if c.Seq > after && time.Since(c.at) < remoteCommandTTL {
				out = append(out, c)
			}
		}
		if len(out) > 0 {
			return out, h.seq
		}
		wake := h.wake
		h.mu.Unlock()
		done := false
		select {
		case <-wake:
		case <-deadline:
			done = true
		case <-ctx.Done():
			done = true
		}
		h.mu.Lock()
		if done {
			return nil, h.seq
		}
	}
}

func (h *remoteHub) newCode() string {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		panic("kinowatch: crypto/rand unavailable: " + err.Error())
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.code, h.codeUntil, h.tries = fmt.Sprintf("%06d", n), time.Now().Add(pairCodeTTL), 0
	return h.code
}

// checkCode allows a few guesses per code: six digits are not much of a secret.
func (h *remoteHub) checkCode(code string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.code == "" || time.Now().After(h.codeUntil) {
		return false
	}
	if subtle.ConstantTimeCompare([]byte(h.code), []byte(strings.TrimSpace(code))) == 1 {
		return true
	}
	if h.tries++; h.tries >= pairAttempts {
		h.code = ""
	}
	return false
}

func waitParam(r *http.Request) time.Duration {
	return min(time.Duration(max(queryInt(r, "wait", 0), 0))*time.Second, remotePollMax)
}

func (s *Server) handleRemotePoll(w http.ResponseWriter, r *http.Request) {
	after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if err != nil {
		after = -1
	}
	cmds, seq := s.remote.poll(r.Context(), after, waitParam(r))
	if cmds == nil {
		cmds = []remoteCommand{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"commands": cmds, "seq": seq})
}

func (s *Server) handleRemoteReport(w http.ResponseWriter, r *http.Request) {
	var p remotePlayer
	if err := decodeJSON(w, r, &p); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.remote.mu.Lock()
	s.remote.player, s.remote.playerAt = p, time.Now()
	s.remote.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleRemoteState(w http.ResponseWriter, _ *http.Request) {
	h := s.remote
	h.mu.Lock()
	out := map[string]any{"connected": h.connectedLocked(), "name": deviceName(), "player": nil}
	if h.player.Active && time.Since(h.playerAt) < remotePlayerTTL {
		out["player"] = h.player
	}
	h.mu.Unlock()
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleRemoteCommand(w http.ResponseWriter, r *http.Request) {
	var c remoteCommand
	if err := decodeJSON(w, r, &c); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !slices.Contains(remoteCommands, c.Type) || (c.Type == "open" && !isNumericID(c.ID)) {
		writeErr(w, http.StatusBadRequest, "unknown command")
		return
	}
	if !s.remote.push(c) {
		writeErr(w, http.StatusConflict, "Откройте KinoWatch на телевизоре")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func isNumericID(id string) bool {
	_, err := strconv.ParseUint(id, 10, 63)
	return err == nil
}

func deviceName() string {
	if n := strings.TrimSpace(os.Getenv("KINOWATCH_DEVICE_NAME")); n != "" {
		return n
	}
	if n, err := os.Hostname(); err == nil && n != "" && n != "localhost" {
		return n
	}
	return "KinoWatch"
}

func (s *Server) handleRemoteHello(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"app": "kinowatch", "name": deviceName(), "tv": s.remoteOnly})
}

func (s *Server) handleRemoteCode(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"code": s.remote.newCode(), "seconds": int(pairCodeTTL.Seconds())})
}

func (s *Server) handleRemotePair(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code string `json:"code"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !s.remote.checkCode(body.Code) {
		writeErr(w, http.StatusForbidden, "Код не подошёл или устарел. Получите новый на втором устройстве.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"key": lanKey(), "name": deviceName(), "tv": s.remoteOnly})
}

// handleRemoteAccess turns the TV's listener on or off and tells the app what to
// put into the QR code. The app adds the address: Android hides the network
// interfaces from Go.
func (s *Server) handleRemoteAccess(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var body struct {
			Enabled bool `json:"enabled"`
		}
		if err := decodeJSON(w, r, &body); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		cur := s.settings.get()
		cur.AllowLAN = body.Enabled
		if _, err := s.settings.save(cur); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		s.syncLANListener(body.Enabled)
	}
	s.lanMu.Lock()
	port := s.lanPort
	s.lanMu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"enabled": s.allowLAN.Load() && port > 0, "port": port, "path": "/?key=" + lanKey()})
}

// RestrictLAN makes the network listener serve only the remote. The TV app calls
// it: its core holds the account, and nobody on the Wi-Fi needs the rest.
func (s *Server) RestrictLAN() {
	s.syncLANListener(false)
	s.remoteOnly = true
	if s.settings.get().AllowLAN {
		s.syncLANListener(true)
	}
}

var remoteAllowed = map[string]bool{
	"GET /api/remote/hello":      true,
	"POST /api/remote/pair":      true,
	"GET /api/remote/state":      true,
	"POST /api/remote/command":   true,
	"GET /api/room":              true,
	"POST /api/room":             true,
	"DELETE /api/room":           true,
	"GET /api/discover/search":   true,
	"GET /api/discover/history":  true,
	"GET /api/discover/watching": true,
	"GET /api/discover/item":     true,
	"GET /api/discover/pick":     true,
	"GET /api/img":               true,
}

func onlyRemote(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'")
			_, _ = w.Write(remotePage)
			return
		}
		if !remoteAllowed[r.Method+" "+r.URL.Path] {
			writeErr(w, http.StatusNotFound, "not available from the network")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// ---------------------------------------------------------------------------
// The other side: devices this program knows
// ---------------------------------------------------------------------------

type pairedDevice struct {
	Addr string `json:"addr"` // ip:port
	Name string `json:"name"`
	TV   bool   `json:"tv"`
	Key  string `json:"key"`
}

type deviceStore struct {
	mu   sync.Mutex
	path string
	list []pairedDevice
}

func newDeviceStore() *deviceStore {
	d := &deviceStore{}
	if dir, err := configDir(); err == nil {
		d.path = filepath.Join(dir, "devices.json")
		if raw, err := os.ReadFile(d.path); err == nil {
			_ = json.Unmarshal(raw, &d.list)
		}
	}
	return d
}

func (d *deviceStore) all() []pairedDevice {
	d.mu.Lock()
	defer d.mu.Unlock()
	return slices.Clone(d.list)
}

func (d *deviceStore) get(addr string) (pairedDevice, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if i := slices.IndexFunc(d.list, func(p pairedDevice) bool { return p.Addr == addr }); i >= 0 {
		return d.list[i], true
	}
	return pairedDevice{}, false
}

func (d *deviceStore) update(addr string, dev *pairedDevice) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.list = slices.DeleteFunc(d.list, func(p pairedDevice) bool {
		return p.Addr == addr || (dev != nil && p.Key == dev.Key) // the router gave it a new address
	})
	if dev != nil {
		d.list = append(d.list, *dev)
	}
	if d.path == "" {
		return nil
	}
	raw, err := json.Marshal(d.list)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(d.path), 0o755); err != nil {
		return err
	}
	return fsutil.AtomicWrite(d.path, raw, 0o600)
}

var lanPorts = []int{8766, 8767, 8768}

// deviceAddr accepts only a private address, with the usual port when none is
// given: this server must not become a way to reach anything else.
func deviceAddr(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if u, err := url.Parse(raw); err == nil && u.Host != "" {
		raw = u.Host
	}
	host, port, err := net.SplitHostPort(raw)
	if err != nil {
		host, port = raw, strconv.Itoa(lanPorts[0])
	}
	ip := net.ParseIP(host)
	n, perr := strconv.Atoi(port)
	if ip == nil || !(ip.IsPrivate() || ip.IsLoopback()) || perr != nil || n < 1024 || n > 65535 {
		return "", errors.New("Нужен адрес из домашней сети, например 192.168.1.20")
	}
	return net.JoinHostPort(ip.String(), port), nil
}

var deviceClient = &http.Client{
	Timeout: remotePollMax + 10*time.Second,
	Transport: &http.Transport{
		DialContext:         (&net.Dialer{Timeout: 3 * time.Second}).DialContext,
		MaxIdleConnsPerHost: 4,
		IdleConnTimeout:     time.Minute,
	},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func callDevice(ctx context.Context, dev pairedDevice, method, target string, body []byte) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, "http://"+dev.Addr+target, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	if dev.Key != "" {
		req.AddCookie(&http.Cookie{Name: lanCookie, Value: dev.Key})
	}
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := deviceClient.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return resp.StatusCode, raw, err
}

// relay answers w with what the paired device says.
func (s *Server) relay(w http.ResponseWriter, r *http.Request, addr, method, target string, body []byte) {
	dev, ok := s.devices.get(addr)
	if !ok {
		writeErr(w, http.StatusNotFound, "Устройство не подключено")
		return
	}
	code, raw, err := callDevice(r.Context(), dev, method, target, body)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "Устройство не отвечает. Проверьте, что KinoWatch на нём открыт.")
		return
	}
	if code == http.StatusUnauthorized {
		writeErr(w, http.StatusForbidden, "Устройство не узнало это приложение. Подключите его заново.")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_, _ = w.Write(raw)
}

type deviceView struct {
	Addr   string `json:"addr"`
	Name   string `json:"name"`
	TV     bool   `json:"tv"`
	Paired bool   `json:"paired"`
	Online bool   `json:"online"`
}

func sayHello(ctx context.Context, addr string) (deviceView, bool) {
	ctx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
	defer cancel()
	code, raw, err := callDevice(ctx, pairedDevice{Addr: addr}, http.MethodGet, "/api/remote/hello", nil)
	var hello struct {
		App  string `json:"app"`
		Name string `json:"name"`
		TV   bool   `json:"tv"`
	}
	if err != nil || code != http.StatusOK || json.Unmarshal(raw, &hello) != nil || hello.App != "kinowatch" {
		return deviceView{}, false
	}
	return deviceView{Addr: addr, Name: hello.Name, TV: hello.TV, Online: true}, true
}

// scanAddrs lists the neighbours of this machine's own addresses.
func scanAddrs(own []string) []string {
	var out []string
	for _, ip := range own[:min(len(own), 2)] {
		dot := strings.LastIndexByte(ip, '.')
		if dot < 0 {
			continue
		}
		for n := 1; n < 255; n++ {
			if host := ip[:dot+1] + strconv.Itoa(n); !slices.Contains(own, host) {
				out = append(out, net.JoinHostPort(host, strconv.Itoa(lanPorts[0])))
			}
		}
	}
	return out
}

func (s *Server) handleDevices(w http.ResponseWriter, r *http.Request) {
	known := s.devices.all()
	views := make([]deviceView, len(known))
	var wg sync.WaitGroup
	for i, d := range known {
		views[i] = deviceView{Addr: d.Addr, Name: d.Name, TV: d.TV, Paired: true}
		wg.Go(func() { _, views[i].Online = sayHello(r.Context(), d.Addr) })
	}
	var mu sync.Mutex
	var found []deviceView
	if r.URL.Query().Get("scan") == "1" {
		slots := make(chan struct{}, 64)
		own := localLANIPs()
		// Android hides the interfaces from Go, so its app names its own address.
		if ip := net.ParseIP(r.URL.Query().Get("ip")).To4(); ip != nil && ip.IsPrivate() {
			own = []string{ip.String()}
		}
		for _, addr := range scanAddrs(own) {
			if slices.ContainsFunc(known, func(d pairedDevice) bool { return d.Addr == addr }) {
				continue
			}
			wg.Go(func() {
				slots <- struct{}{}
				defer func() { <-slots }()
				if v, ok := sayHello(r.Context(), addr); ok {
					mu.Lock()
					found = append(found, v)
					mu.Unlock()
				}
			})
		}
	}
	wg.Wait()
	slices.SortFunc(found, func(a, b deviceView) int { return strings.Compare(a.Addr, b.Addr) })
	writeJSON(w, http.StatusOK, map[string]any{"items": append(views, found...)})
}

func (s *Server) handleDevicePair(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Addr string `json:"addr"`
		Code string `json:"code"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	addr, err := deviceAddr(body.Addr)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	payload, _ := json.Marshal(map[string]string{"code": body.Code})
	code, raw, err := callDevice(r.Context(), pairedDevice{Addr: addr}, http.MethodPost, "/api/remote/pair", payload)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "Устройство не отвечает. Проверьте адрес и что доступ на нём включён.")
		return
	}
	dev := pairedDevice{Addr: addr}
	var answer struct {
		Key  string `json:"key"`
		Name string `json:"name"`
		TV   bool   `json:"tv"`
	}
	if code != http.StatusOK || json.Unmarshal(raw, &answer) != nil || answer.Key == "" {
		writeErr(w, http.StatusForbidden, "Код не подошёл или устарел. Получите новый на втором устройстве.")
		return
	}
	dev.Key, dev.Name, dev.TV = answer.Key, answer.Name, answer.TV
	if err := s.devices.update(addr, &dev); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, deviceView{Addr: dev.Addr, Name: dev.Name, TV: dev.TV, Paired: true, Online: true})
}

func (s *Server) handleDeviceForget(w http.ResponseWriter, r *http.Request) {
	if err := s.devices.update(r.URL.Query().Get("addr"), nil); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleDeviceOpen starts a title on a paired TV, from the given second.
func (s *Server) handleDeviceOpen(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Addr     string  `json:"addr"`
		ID       string  `json:"id"`
		Season   int     `json:"season"`
		Episode  int     `json:"episode"`
		Position float64 `json:"position"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	payload, _ := json.Marshal(remoteCommand{Type: "open", ID: body.ID, Season: body.Season, Episode: body.Episode, Position: body.Position})
	s.relay(w, r, body.Addr, http.MethodPost, "/api/remote/command", payload)
}
