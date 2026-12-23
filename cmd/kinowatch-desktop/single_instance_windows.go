//go:build windows

package main

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const instanceMutexName = `Local\KinoWatchDesktopInstance`

var (
	modKernel32     = syscall.NewLazyDLL("kernel32.dll")
	procCreateMutex = modKernel32.NewProc("CreateMutexW")
	procCloseHandle = modKernel32.NewProc("CloseHandle")
)

const errAlreadyExists = 183

// acquireSingleInstance ensures only one enhanced kinowatch-desktop process runs at
// a time. If another instance is already healthy, it opens its URL in the
// browser (unless noOpen is true) and returns (nil, true) so the caller exits.
func acquireSingleInstance(noOpen bool) (release func(), alreadyRunning bool) {
	namePtr, err := syscall.UTF16PtrFromString(instanceMutexName)
	if err != nil {
		return func() {}, false
	}
	h, _, lastErr := procCreateMutex.Call(0, 0, uintptr(unsafe.Pointer(namePtr)))
	if h == 0 {
		return func() {}, false
	}
	if errno, ok := lastErr.(syscall.Errno); ok && errno == errAlreadyExists {
		_, _, _ = procCloseHandle.Call(h)
		if existingURL := readRunningURL(); existingURL != "" && isInstanceAlive(existingURL) {
			if !noOpen {
				// Ask the already-running KinoWatch Desktop process to open or focus its native window.
				if !triggerExistingDesktopWindow(existingURL) {
					openBrowser(existingURL)
				}
			}
			return nil, true
		}
		// Previous process crashed or is restarting without releasing cleanly yet.
		return func() {}, false
	}
	return func() {
		clearRunningURL()
		_, _, _ = procCloseHandle.Call(h)
	}, false
}

func instanceURLFile() string {
	if xdg := os.Getenv("XDG_CONFIG_HOME"); xdg != "" {
		return filepath.Join(xdg, "kinopub", "kinowatch-desktop.url")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", "kinopub", "kinowatch-desktop.url")
}

func saveRunningURL(u string) {
	p := instanceURLFile()
	if p == "" {
		return
	}
	_ = os.MkdirAll(filepath.Dir(p), 0o755)
	_ = os.WriteFile(p, []byte(u), 0o600)
}

func readRunningURL() string {
	p := instanceURLFile()
	if p == "" {
		return ""
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func clearRunningURL() {
	if p := instanceURLFile(); p != "" {
		_ = os.Remove(p)
	}
}

func isInstanceAlive(baseURL string) bool {
	c := &http.Client{Timeout: 800 * time.Millisecond}
	resp, err := c.Get(strings.TrimRight(baseURL, "/") + "/api/health")
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func triggerExistingDesktopWindow(baseURL string) bool {
	c := &http.Client{Timeout: 1200 * time.Millisecond}
	resp, err := c.Post(strings.TrimRight(baseURL, "/")+"/api/window/show", "application/json", nil)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}
