//go:build windows

package gui

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows/registry"
)

const (
	autostartRegPath = `Software\Microsoft\Windows\CurrentVersion\Run`
	autostartRegName = "KinoPubGUI"
)

// AutostartSupported reports whether OS autostart management is available.
func AutostartSupported() bool { return true }

// AutostartEnabled reports whether this executable is registered to start with Windows.
func AutostartEnabled() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, autostartRegPath, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	val, _, err := k.GetStringValue(autostartRegName)
	if err != nil || strings.TrimSpace(val) == "" {
		return false
	}
	return true
}

// SetAutostart registers or removes the current executable from Windows login autostart.
// Launches with -no-open so it sits quietly in the tray after reboot.
func SetAutostart(enable bool) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, autostartRegPath, registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("open registry key: %w", err)
	}
	defer k.Close()
	if !enable {
		err := k.DeleteValue(autostartRegName)
		if err == registry.ErrNotExist {
			return nil
		}
		return err
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	cmd := fmt.Sprintf(`"%s" -no-open`, exe)
	return k.SetStringValue(autostartRegName, cmd)
}

// RefreshAutostart points the login entry at this program when it still names
// the executable from before the rename to KinoWatch Desktop. Entries for any
// other path are left alone, so a test build never takes autostart over.
func RefreshAutostart() {
	k, err := registry.OpenKey(registry.CURRENT_USER, autostartRegPath, registry.QUERY_VALUE)
	if err != nil {
		return
	}
	val, _, err := k.GetStringValue(autostartRegName)
	k.Close()
	if err == nil && isOldAutostart(val) {
		_ = SetAutostart(true)
	}
}

func isOldAutostart(command string) bool {
	path, _, _ := strings.Cut(strings.TrimPrefix(strings.TrimSpace(command), `"`), `"`)
	name := strings.ToLower(filepath.Base(path))
	return strings.HasPrefix(name, "kino-watch-desktop") && strings.HasSuffix(name, ".exe")
}
