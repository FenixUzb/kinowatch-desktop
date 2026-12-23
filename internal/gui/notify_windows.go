//go:build windows

package gui

import (
	"os"
	"os/exec"
	"strings"
	"syscall"
)

// sendDesktopNotification displays a native Windows Toast notification using
// the built-in WinRT ToastNotificationManager via PowerShell (hidden window,
// no external dependencies). Runs asynchronously and never blocks callers.
func sendDesktopNotification(title, body string) {
	title = escapeXML(strings.TrimSpace(title))
	body = escapeXML(strings.TrimSpace(body))
	if title == "" && body == "" {
		return
	}
	cmd := exec.Command("powershell", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", toastScript)
	// The text travels as data, never as part of the script: titles come from the
	// catalog, and PowerShell takes even a typographic apostrophe for a quote.
	cmd.Env = append(os.Environ(), "KW_TOAST_TITLE="+title, "KW_TOAST_BODY="+body)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	go func() { _ = cmd.Run() }()
}

const toastScript = `
$ErrorActionPreference = 'SilentlyContinue'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>' + $env:KW_TOAST_TITLE + '</text><text>' + $env:KW_TOAST_BODY + '</text></binding></visual></toast>')
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('KinoWatch Desktop')
$notifier.Show($toast)
`

func escapeXML(s string) string {
	// Control characters are not allowed in XML, a null byte not in a variable.
	s = strings.Map(func(r rune) rune {
		if r < 0x20 {
			return ' '
		}
		return r
	}, s)
	r := strings.NewReplacer(
		"&", "&amp;",
		"<", "&lt;",
		">", "&gt;",
		`"`, "&quot;",
		"'", "&apos;",
	)
	return r.Replace(s)
}
