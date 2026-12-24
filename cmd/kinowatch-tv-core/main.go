// Command kinowatch-tv-core is the engine inside the Android TV app: the same
// server as the desktop program, without the web page. The network sees only the
// phone remote, and only when it is switched on in the app.
package main

import (
	"context"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"testing/fstest"
	"time"

	"github.com/FenixUzb/kinowatch-desktop/internal/gui"
)

var version = "dev"

func main() {
	addr := flag.String("addr", "127.0.0.1:18791", "loopback listen address")
	flag.Parse()

	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		// Fall back to an ephemeral loopback port if the preferred one is busy.
		ln, err = net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			fmt.Fprintf(os.Stderr, "listen failed: %v\n", err)
			os.Exit(1)
		}
	}

	srv := gui.NewServer(version, fstest.MapFS{})
	srv.RestrictLAN()
	httpSrv := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 15 * time.Second,
	}

	// Announce the bound URL so the Android TV Kotlin host connects immediately.
	fmt.Printf("READY http://%s\n", ln.Addr().String())
	_ = os.Stdout.Sync()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	go func() {
		<-sigCh
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		srv.CloseAux()
		_ = httpSrv.Shutdown(ctx)
	}()

	if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
		fmt.Fprintf(os.Stderr, "serve error: %v\n", err)
		os.Exit(1)
	}
}
