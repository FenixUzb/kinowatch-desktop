// Command kinowatch-desktop is a desktop client for kino.watch: it serves the
// embedded web interface on this computer and opens it in a window of its own.
package main

import (
	"context"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"syscall"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/gui"
	"github.com/FenixUzb/kinowatch-desktop/internal/lib/termx"
	"github.com/FenixUzb/kinowatch-desktop/web"
)

var version = "dev"

func main() {
	os.Exit(run())
}

func run() int {
	var (
		addr        string
		noOpen      bool
		useBrowser  bool
		lan         bool
		showVersion bool
	)
	flag.StringVar(&addr, "addr", "127.0.0.1:8769", "address to listen on (host:port)")
	flag.BoolVar(&noOpen, "no-open", false, "do not open the desktop window automatically")
	flag.BoolVar(&useBrowser, "browser", false, "open in default web browser instead of native desktop window")
	flag.BoolVar(&lan, "lan", false, "enable phone/tablet Wi-Fi access on the local network")
	flag.BoolVar(&showVersion, "version", false, "print version and exit")
	flag.Usage = func() {
		fmt.Fprintf(os.Stderr, "kinowatch-desktop %s — a desktop client for kino.watch\n\n", version)
		fmt.Fprintf(os.Stderr, "Usage:\n  kinowatch-desktop [flags]\n\nFlags:\n")
		flag.PrintDefaults()
	}
	flag.Parse()

	if showVersion {
		fmt.Printf("kinowatch-desktop %s\n", version)
		return 0
	}

	releaseInstance, alreadyRunning := acquireSingleInstance(noOpen)
	if alreadyRunning {
		return 0
	}
	defer releaseInstance()
	gui.RefreshAutostart()

	srv := gui.NewServer(version, web.Dist())
	defer srv.CloseAux()
	defer srv.StopDownloads()
	if lan {
		srv.SetAllowLAN(true)
	}
	// Followed series are checked for new episodes in the background.
	srv.StartWatcher()
	srv.AnnounceDevice()

	// Bind the listener up front on a stable default port (8769 → 8770 → 8771 →
	// ephemeral) so browser localStorage, preferences and caches survive restarts.
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		host, _, _ := net.SplitHostPort(addr)
		if host == "" {
			host = "127.0.0.1"
		}
		for _, fallbackPort := range []string{"8770", "8771", "0"} {
			ln, err = net.Listen("tcp", net.JoinHostPort(host, fallbackPort))
			if err == nil {
				fmt.Fprintf(os.Stderr, "kinowatch-desktop: %s is unavailable; listening on %s\n", addr, ln.Addr().String())
				break
			}
		}
		if err != nil {
			fmt.Fprintf(os.Stderr, "kinowatch-desktop: cannot listen: %v\n", err)
			return 1
		}
	}

	url := "http://" + ln.Addr().String()
	saveRunningURL(url)
	baseHandler := srv.Handler()
	rootHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/api/window/show" {
			openDesktopWindow(url)
			w.WriteHeader(http.StatusOK)
			return
		}
		baseHandler.ServeHTTP(w, r)
	})
	httpSrv := &http.Server{
		Handler:           rootHandler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	// Let the update endpoint restart us: it signals here, and we re-exec the
	// freshly installed binary on the same address (with -no-open) so the open
	// browser tab simply reconnects over SSE.
	restartCh := make(chan struct{}, 1)
	srv.SetRestart(func() {
		srv.StopDownloads()
		select {
		case restartCh <- struct{}{}:
		default:
		}
	})

	banner(url)

	errCh := make(chan error, 1)
	go func() { errCh <- httpSrv.Serve(ln) }()

	if !noOpen {
		go func() {
			time.Sleep(30 * time.Millisecond)
			if useBrowser {
				openBrowser(url)
			} else {
				openDesktopWindow(url)
			}
		}()
	}

	// Block until the server stops. On macOS (inside a .app) runApp runs a tiny
	// Cocoa application so there's a real Dock icon and ⌘Q; elsewhere it just
	// waits on the server, a self-update restart, or an interrupt signal.
	return runApp(srv, httpSrv, ln, errCh, restartCh)
}

// runHeadless blocks until the server stops — a fatal serve error, a self-update
// restart, or an interrupt (Ctrl-C / SIGTERM) — and returns a process exit code.
// It is the whole lifecycle for CLI/headless runs and on platforms without a
// native app shell.
func runHeadless(srv *http.Server, ln net.Listener, errCh <-chan error, restartCh <-chan struct{}) int {
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	select {
	case err := <-errCh:
		if err != nil && err != http.ErrServerClosed {
			fmt.Fprintf(os.Stderr, "kinowatch-desktop: server error: %v\n", err)
			return 1
		}
	case <-restartCh:
		return performRestart(ln)
	case <-sigCh:
		fmt.Fprintln(os.Stderr, "\nkinowatch-desktop: shutting down…")
		gracefulShutdown(srv)
	}
	return 0
}

// gracefulShutdown asks the server to stop, giving in-flight requests a few
// seconds to finish.
func gracefulShutdown(srv *http.Server) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}

// performRestart re-execs the freshly installed binary on the same address (with
// -no-open) so the open browser tab simply reconnects over SSE. It returns a
// process exit code; on Unix a successful re-exec replaces the image and does
// not return.
func performRestart(ln net.Listener) int {
	fmt.Fprintln(os.Stderr, "\nkinowatch-desktop: update installed — restarting…")
	boundAddr := ln.Addr().String()
	_ = ln.Close() // release the port for the new process
	exe, err := os.Executable()
	if err != nil {
		fmt.Fprintf(os.Stderr, "kinowatch-desktop: cannot locate executable: %v\n", err)
		return 1
	}
	if err := reexec(exe, []string{"-addr", boundAddr, "-no-open"}); err != nil {
		fmt.Fprintf(os.Stderr, "kinowatch-desktop: restart failed (please relaunch manually): %v\n", err)
		return 1
	}
	return 0
}

func banner(url string) {
	reset, bold, cyan, dim := "", "", "", ""
	if useColor(os.Stdout) {
		reset, bold, cyan, dim = "\033[0m", "\033[1m", "\033[36m", "\033[2m"
	}
	fmt.Printf("\n  %s%sKinoWatch Desktop%s %s%s\n", bold, cyan, reset, dim, version+reset)
	fmt.Printf("  %s▸%s  %s%s%s\n", cyan, reset, bold, url, reset)
	fmt.Printf("  %sPress Ctrl-C to stop%s\n\n", dim, reset)
}

// useColor reports whether ANSI colors should be emitted to f: only when it is a
// real terminal and NO_COLOR is unset. On Windows it best-effort enables virtual
// terminal processing so modern consoles render the escapes instead of garbage.
func useColor(f *os.File) bool {
	if os.Getenv("NO_COLOR") != "" {
		return false
	}
	if !termx.IsTTY(f) {
		return false
	}
	return enableVT(f)
}

// openBrowser opens the given URL in the default browser, best-effort.
func openBrowser(url string) {
	var cmd string
	var args []string
	switch runtime.GOOS {
	case "darwin":
		cmd = "open"
		args = []string{url}
	case "windows":
		cmd = "rundll32"
		args = []string{"url.dll,FileProtocolHandler", url}
	default: // linux, bsd, …
		cmd = "xdg-open"
		args = []string{url}
	}
	_ = exec.Command(cmd, args...).Start()
}
