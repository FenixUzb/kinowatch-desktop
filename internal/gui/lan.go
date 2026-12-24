package gui

import (
	"crypto/rand"
	"crypto/subtle"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/lib/fsutil"
)

// NetworkInfo describes local-network access for controlling the app from a phone.
type NetworkInfo struct {
	AllowLAN bool     `json:"allowLan"`
	URLs     []string `json:"urls"`
	Port     int      `json:"port,omitempty"`
}

// isLANHost reports whether host is a private/local-network hostname or IP
// (loopback, RFC1918 private IPv4, link-local, *.local, or single-label host).
func isLANHost(host string) bool {
	if isLoopbackHost(host) {
		return true
	}
	h, _, err := net.SplitHostPort(host)
	if err != nil {
		h = host
	}
	h = strings.Trim(h, "[]")
	if ip := net.ParseIP(h); ip != nil {
		return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
	}
	lower := strings.ToLower(h)
	if strings.HasSuffix(lower, ".local") || !strings.Contains(lower, ".") {
		return true
	}
	return false
}

// localLANIPs returns non-loopback private IPv4 addresses of this machine,
// ordered with typical home Wi-Fi/Ethernet ranges (192.168.x.x, 10.x.x.x) first.
func localLANIPs() []string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	type cand struct {
		ip   string
		prio int
	}
	var cands []cand
	seen := make(map[string]bool)
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		name := strings.ToLower(iface.Name)
		virtual := strings.Contains(name, "vethernet") ||
			strings.Contains(name, "wsl") ||
			strings.Contains(name, "docker") ||
			strings.Contains(name, "vmware") ||
			strings.Contains(name, "virtualbox") ||
			strings.Contains(name, "tailscale") ||
			strings.Contains(name, "zerotier") ||
			strings.Contains(name, "hyper-v")

		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip4 := ipNet.IP.To4()
			if ip4 == nil || !ip4.IsPrivate() {
				continue
			}
			s := ip4.String()
			if seen[s] {
				continue
			}
			seen[s] = true
			prio := 2
			if ip4[0] == 192 && ip4[1] == 168 {
				prio = 0
			} else if ip4[0] == 10 {
				prio = 1
			}
			if virtual {
				prio += 10
			}
			cands = append(cands, cand{ip: s, prio: prio})
		}
	}
	sort.SliceStable(cands, func(i, j int) bool {
		if cands[i].prio != cands[j].prio {
			return cands[i].prio < cands[j].prio
		}
		return cands[i].ip < cands[j].ip
	})
	out := make([]string, 0, len(cands))
	for _, c := range cands {
		out = append(out, c.ip)
	}
	return out
}

// syncLANListener starts or stops the auxiliary 0.0.0.0 listener used for
// phone/tablet Wi-Fi access without interrupting the main loopback listener.
func (s *Server) syncLANListener(enable bool) {
	s.lanMu.Lock()
	defer s.lanMu.Unlock()

	s.allowLAN.Store(enable)
	if !enable {
		if s.lanSrv != nil {
			_ = s.lanSrv.Close()
			s.lanSrv = nil
		}
		if s.lanLn != nil {
			_ = s.lanLn.Close()
			s.lanLn = nil
		}
		s.lanPort = 0
		return
	}
	if s.lanLn != nil {
		return // already running
	}

	// Prefer a stable memorable port (8766, then 8767, then ephemeral) so the
	// phone bookmark stays valid across restarts.
	var ln net.Listener
	var err error
	for _, p := range []int{8766, 8767, 8768, 0} {
		ln, err = net.Listen("tcp", fmt.Sprintf("0.0.0.0:%d", p))
		if err == nil {
			break
		}
	}
	if err != nil {
		return
	}
	tcpAddr, _ := ln.Addr().(*net.TCPAddr)
	s.lanLn = ln
	if tcpAddr != nil {
		s.lanPort = tcpAddr.Port
	}
	handler := s.Handler()
	if s.remoteOnly {
		handler = onlyRemote(handler)
	}
	srv := &http.Server{
		Handler:           requireLANKey(lanKey(), handler),
		ReadHeaderTimeout: 10 * time.Second,
	}
	s.lanSrv = srv
	go func() { _ = srv.Serve(ln) }()
}

const lanCookie = "kw_lan"

// lanKey is the secret a phone must present: it comes with the address in the QR
// code. It is kept between runs so a bookmarked phone stays connected; when it
// cannot be stored, a fresh one lasts until the app exits.
var lanKey = sync.OnceValue(func() string {
	dir, err := configDir()
	if err != nil {
		return rand.Text()
	}
	path := filepath.Join(dir, "lan.key")
	if raw, err := os.ReadFile(path); err == nil {
		if key := strings.TrimSpace(string(raw)); len(key) >= 20 {
			return key
		}
	}
	key := rand.Text()
	if err := os.MkdirAll(dir, 0o755); err == nil {
		_ = fsutil.AtomicWrite(path, []byte(key), 0600)
	}
	return key
})

// requireLANKey lets only devices that opened the address with the key in, and
// remembers them with a cookie. Without it anyone on the same Wi-Fi could use the
// signed-in account, delete downloads and change settings.
func requireLANKey(key string, next http.Handler) http.Handler {
	matches := func(v string) bool { return subtle.ConstantTimeCompare([]byte(v), []byte(key)) == 1 }
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Finding a device and trading its code for the key come before the key.
		if r.URL.Path == "/api/remote/hello" || r.URL.Path == "/api/remote/pair" {
			next.ServeHTTP(w, r)
			return
		}
		if c, err := r.Cookie(lanCookie); err == nil && matches(c.Value) {
			next.ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/" && matches(r.URL.Query().Get("key")) {
			http.SetCookie(w, &http.Cookie{
				Name: lanCookie, Value: key, Path: "/", MaxAge: 365 * 24 * 3600,
				HttpOnly: true, SameSite: http.SameSiteLaxMode,
			})
			http.Redirect(w, r, "/", http.StatusSeeOther) // keeps the key out of the address bar
			return
		}
		writeErr(w, http.StatusUnauthorized, "Откройте приложение по QR-коду из настроек на компьютере. / Open the app with the QR code from Settings on the computer.")
	})
}

func (s *Server) networkInfo() NetworkInfo {
	s.lanMu.Lock()
	allow := s.allowLAN.Load()
	port := s.lanPort
	s.lanMu.Unlock()

	info := NetworkInfo{AllowLAN: allow, Port: port, URLs: []string{}}
	if allow && port > 0 {
		for _, ip := range localLANIPs() {
			info.URLs = append(info.URLs, fmt.Sprintf("http://%s:%d/?key=%s", ip, port, lanKey()))
		}
	}
	return info
}
