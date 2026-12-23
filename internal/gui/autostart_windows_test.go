package gui

import "testing"

func TestIsOldAutostart(t *testing.T) {
	for cmd, want := range map[string]bool{
		`"D:\My Apps\kino-watch-desktop.exe" -no-open`:     true,
		`"D:\My Apps\kino-watch-desktop-new.exe" -no-open`: true,
		`"D:\My Apps\kinowatch-desktop.exe" -no-open`:      false,
		`"C:\Tools\other.exe" -no-open`:                    false,
		"":                                                 false,
	} {
		if got := isOldAutostart(cmd); got != want {
			t.Errorf("isOldAutostart(%q) = %v, want %v", cmd, got, want)
		}
	}
}
