//go:build !windows

package gui

// freeRAM is only measured on Windows; elsewhere the Settings limit stands alone.
func freeRAM() int64 { return 0 }
