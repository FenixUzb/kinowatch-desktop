package gui

import (
	"os"
	"runtime"
	"strconv"
)

// A TV box has far less memory than a computer, so Android gets smaller
// defaults, and the host app can set each budget through the environment.
func budget(env string, desktop, android int) int {
	if n, err := strconv.Atoi(os.Getenv(env)); err == nil && n > 0 {
		return n
	}
	if runtime.GOOS == "android" {
		return android
	}
	return desktop
}
