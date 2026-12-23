//go:build !((darwin && cgo) || windows || (linux && cgo))

package main

import (
	"net"
	"net/http"

	"github.com/FenixUzb/kinowatch-desktop/internal/gui"
)

func runApp(_ *gui.Server, srv *http.Server, ln net.Listener, errCh <-chan error, restartCh <-chan struct{}) int {
	return runHeadless(srv, ln, errCh, restartCh)
}
