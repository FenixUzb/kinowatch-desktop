//go:build !windows

package gui

import "fmt"

// AutostartSupported reports whether OS autostart management is available.
func AutostartSupported() bool { return false }

// AutostartEnabled reports whether this executable is registered to start on login.
func AutostartEnabled() bool { return false }

// SetAutostart is unsupported on non-Windows platforms here.
func SetAutostart(bool) error { return fmt.Errorf("autostart is only supported on Windows") }

// RefreshAutostart is a no-op where autostart is not managed.
func RefreshAutostart() {}
