//go:build windows

package procutil

import (
	"os/exec"
	"syscall"
)

// createNoWindow is Win32 CREATE_NO_WINDOW (0x08000000): launches a console
// child without creating or flashing a conhost/cmd window.
const createNoWindow = 0x08000000

// HideWindow configures cmd on Windows so console utilities (ffmpeg, ffprobe,
// powershell, tar, cmd.exe, wmic) never flash phantom black command windows
// when spawned from a -H=windowsgui desktop executable.
func HideWindow(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
	cmd.SysProcAttr.CreationFlags |= createNoWindow
}
