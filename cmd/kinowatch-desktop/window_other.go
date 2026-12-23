//go:build !windows

package main

func openDesktopWindow(targetURL string) {
	openBrowser(targetURL)
}

func closeDesktopWindow() {}
