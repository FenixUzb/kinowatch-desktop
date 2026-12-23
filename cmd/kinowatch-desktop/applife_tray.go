//go:build (darwin && cgo) || windows || (linux && cgo)

package main

import (
	_ "embed"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"fyne.io/systray"
	"github.com/FenixUzb/kinowatch-desktop/internal/gui"
)

//go:embed trayicon.png
var trayIconPNG []byte

//go:embed trayicon.ico
var trayIconICO []byte

func init() {
	runtime.LockOSThread()
}

func runApp(appSrv *gui.Server, srv *http.Server, ln net.Listener, errCh <-chan error, restartCh <-chan struct{}) int {
	if !useTray() {
		return runHeadless(srv, ln, errCh, restartCh)
	}
	url := "http://" + ln.Addr().String()

	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
		select {
		case err := <-errCh:
			if err != nil && err != http.ErrServerClosed {
				fmt.Fprintf(os.Stderr, "kinowatch-desktop: server error: %v\n", err)
				os.Exit(1)
			}
			os.Exit(0)
		case <-restartCh:
			os.Exit(performRestart(ln))
		case <-sigCh:
			appSrv.StopDownloads()
			gracefulShutdown(srv)
			os.Exit(0)
		}
	}()

	stopTooltip := make(chan struct{})

	onReady := func() {
		if runtime.GOOS == "windows" {
			systray.SetIcon(trayIconICO)
		} else {
			systray.SetIcon(trayIconPNG)
		}
		systray.SetTitle("")
		systray.SetTooltip("KinoWatch Desktop")

		mOpen := systray.AddMenuItem("Открыть KinoWatch", "Открыть окно приложения KinoWatch Desktop")
		mBrowser := systray.AddMenuItem("Открыть в браузере", "Открыть веб-интерфейс в браузере")
		mFolder := systray.AddMenuItem("Открыть папку загрузок", "Открыть папку со скачанными файлами")
		systray.AddSeparator()
		mCheckWatch := systray.AddMenuItem("Проверить новые серии", "Проверить отслеживаемые сериалы прямо сейчас")
		mPauseResume := systray.AddMenuItem("Пауза / Продолжить всё", "Поставить на паузу или возобновить загрузки")

		var mAutostart *systray.MenuItem
		if gui.AutostartSupported() {
			systray.AddSeparator()
			mAutostart = systray.AddMenuItemCheckbox("Запускать вместе с Windows", "Автозапуск в трее при входе в систему", gui.AutostartEnabled())
		}
		systray.AddSeparator()
		mQuit := systray.AddMenuItem("Выход", "Остановить сервер и выйти")

		// Periodically refresh tray tooltip and autostart checkmark.
		go func() {
			ticker := time.NewTicker(3 * time.Second)
			defer ticker.Stop()
			lastActive := -1
			for {
				select {
				case <-stopTooltip:
					return
				case <-ticker.C:
					active := appSrv.ActiveJobCount()
					if active != lastActive {
						lastActive = active
						if active > 0 {
							systray.SetTooltip(fmt.Sprintf("KinoWatch Desktop · загружается: %d", active))
						} else {
							systray.SetTooltip("KinoWatch Desktop")
						}
					}
					if mAutostart != nil {
						if gui.AutostartEnabled() {
							mAutostart.Check()
						} else {
							mAutostart.Uncheck()
						}
					}
				}
			}
		}()

		go func() {
			var autoCh <-chan struct{}
			if mAutostart != nil {
				autoCh = mAutostart.ClickedCh
			}
			for {
				select {
				case <-mOpen.ClickedCh:
					openDesktopWindow(url)
				case <-mBrowser.ClickedCh:
					openBrowser(url)
				case <-mFolder.ClickedCh:
					_ = appSrv.OpenOutputFolder()
				case <-mCheckWatch.ClickedCh:
					appSrv.CheckAllWatchesAsync()
				case <-mPauseResume.ClickedCh:
					_, _ = appSrv.PauseOrResumeAll()
				case <-autoCh:
					next := !gui.AutostartEnabled()
					if err := gui.SetAutostart(next); err == nil && mAutostart != nil {
						if next {
							mAutostart.Check()
						} else {
							mAutostart.Uncheck()
						}
					}
				case <-mQuit.ClickedCh:
					closeDesktopWindow()
					close(stopTooltip)
					systray.Quit()
					return
				}
			}
		}()
	}

	systray.Run(onReady, func() { gracefulShutdown(srv) })
	return 0
}

func useTray() bool {
	switch runtime.GOOS {
	case "darwin":
		return insideAppBundle()
	case "linux":
		return os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != ""
	default: // windows
		return true
	}
}

func insideAppBundle() bool {
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	if r, err := filepath.EvalSymlinks(exe); err == nil {
		exe = r
	}
	return strings.Contains(exe, ".app/Contents/MacOS/")
}
