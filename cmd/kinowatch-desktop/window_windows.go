//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	webview2 "github.com/jchv/go-webview2"
)

var (
	modWinKernel32          = syscall.NewLazyDLL("kernel32.dll")
	procGetModuleHandleW    = modWinKernel32.NewProc("GetModuleHandleW")
	modShcore               = syscall.NewLazyDLL("shcore.dll")
	procSetProcessDpiAware  = modShcore.NewProc("SetProcessDpiAwareness")
	modDwmapi               = syscall.NewLazyDLL("dwmapi.dll")
	procDwmSetWindowAttr    = modDwmapi.NewProc("DwmSetWindowAttribute")
	modGdi32                = syscall.NewLazyDLL("gdi32.dll")
	procCreateSolidBrush    = modGdi32.NewProc("CreateSolidBrush")
	modUser32               = syscall.NewLazyDLL("user32.dll")
	procSetDpiAwareCtx      = modUser32.NewProc("SetProcessDpiAwarenessContext")
	procSetProcessDPIAware  = modUser32.NewProc("SetProcessDPIAware")
	procGetDpiForSystem     = modUser32.NewProc("GetDpiForSystem")
	procGetDpiForWindow     = modUser32.NewProc("GetDpiForWindow")
	procGetSystemMetrics    = modUser32.NewProc("GetSystemMetrics")
	procShowWindow          = modUser32.NewProc("ShowWindow")
	procSetForegroundWindow = modUser32.NewProc("SetForegroundWindow")
	procIsIconic            = modUser32.NewProc("IsIconic")
	procLoadImageW          = modUser32.NewProc("LoadImageW")
	procSendMessageW        = modUser32.NewProc("SendMessageW")
	procSetWindowPos        = modUser32.NewProc("SetWindowPos")
	procGetWindowLongPtrW   = modUser32.NewProc("GetWindowLongPtrW")
	procSetWindowLongPtrW   = modUser32.NewProc("SetWindowLongPtrW")
	procSetClassLongPtrW    = modUser32.NewProc("SetClassLongPtrW")
	procInvalidateRect      = modUser32.NewProc("InvalidateRect")
	procGetWindowPlacement  = modUser32.NewProc("GetWindowPlacement")
	procSetWindowPlacement  = modUser32.NewProc("SetWindowPlacement")
	procMonitorFromWindow   = modUser32.NewProc("MonitorFromWindow")
	procGetMonitorInfoW     = modUser32.NewProc("GetMonitorInfoW")
	darkBrushOnce           sync.Once
	darkBgBrush             uintptr
)

const (
	dwmwaUseImmersiveDarkModeOld = 19
	dwmwaUseImmersiveDarkMode    = 20
	dwmwaWindowCornerPreference  = 33
	dwmwaCaptionColor            = 35
	dwmwcDoNotRound              = 1
	dwmwcRound                   = 2
	darkColorRef                 = 0x00120B08 // BGR for #080B12, the page background
	swRestore                    = 9
	swShow                       = 5
	wmSetIcon                    = 0x0080
	iconSmall                    = 0
	iconBig                      = 1
	imageIcon                    = 1
	lrDefaultColor               = 0x0000
	lrShared                     = 0x8000
	smCxScreen                   = 0
	smCyScreen                   = 1
	smCxSmIcon                   = 49
	smCySmIcon                   = 50
	smCxIcon                     = 11
	smCyIcon                     = 12
	swpNoSize                    = 0x0001
	swpNoMove                    = 0x0002
	swpNoZOrder                  = 0x0004
	swpNoActivate                = 0x0010
	swpFrameChanged              = 0x0020
	swpShowWindow                = 0x0040
	swpNoOwnerZOrder             = 0x0200
	monitorDefaultToNearest      = 0x00000002
	wsCaption                    = 0x00C00000
	wsThickFrame                 = 0x00040000
	wsMinimizeBox                = 0x00020000
	wsMaximizeBox                = 0x00010000
	wsSysMenu                    = 0x00080000
	wsMaximize                   = 0x01000000
	wsExDlgModalFrame            = 0x00000001
	wsExWindowEdge               = 0x00000100
	wsExClientEdge               = 0x00000200
	wsExStaticEdge               = 0x00020000
)

type winPoint struct {
	X, Y int32
}

type winRect struct {
	Left, Top, Right, Bottom int32
}

type winPlacement struct {
	Length           uint32
	Flags            uint32
	ShowCmd          uint32
	PtMinPosition    winPoint
	PtMaxPosition    winPoint
	RcNormalPosition winRect
}

type winMonitorInfo struct {
	CbSize    uint32
	RcMonitor winRect
	RcWork    winRect
	DwFlags   uint32
}

func init() {
	enablePerMonitorDPI()
	configureGPUWebView2()
}

// configureGPUWebView2 enables full hardware GPU rasterization, D3D11 ANGLE,
// zero-copy texture uploads, and hardware video decode (including 4K HEVC)
// in Edge WebView2 so blur effects and 4K playback render smoothly on GPU.
func configureGPUWebView2() {
	const gpuArgs = "--use-angle=d3d11 --force_high_performance_gpu --enable-gpu-rasterization --enable-zero-copy --ignore-gpu-blocklist --enable-accelerated-video-decode --enable-accelerated-mjpeg-decode --enable-features=PlatformHEVCDecoderSupport,CanvasOopRasterization"
	existing := strings.TrimSpace(os.Getenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"))
	if existing == "" {
		_ = os.Setenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", gpuArgs)
	} else if !strings.Contains(existing, "--enable-gpu-rasterization") {
		_ = os.Setenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", existing+" "+gpuArgs)
	}
}

// enablePerMonitorDPI switches the process to Per-Monitor V2 DPI awareness so
// Windows renders WebView2 at native display resolution instead of blurry DWM
// bitmap upscaling on 125%/150%/200% displays.
func enablePerMonitorDPI() {
	// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (HANDLE)-4
	dpiCtxPerMonitorV2 := ^uintptr(3)
	if procSetDpiAwareCtx.Find() == nil {
		if r, _, _ := procSetDpiAwareCtx.Call(dpiCtxPerMonitorV2); r != 0 {
			return
		}
	}
	if procSetProcessDpiAware.Find() == nil {
		// PROCESS_PER_MONITOR_DPI_AWARE = 2
		if r, _, _ := procSetProcessDpiAware.Call(2); r == 0 {
			return
		}
	}
	if procSetProcessDPIAware.Find() == nil {
		_, _, _ = procSetProcessDPIAware.Call()
	}
}

type desktopWindow struct {
	mu             sync.Mutex
	wv             webview2.WebView
	hwnd           uintptr
	running        bool
	fullscreen     bool
	savedStyle     uintptr
	savedExStyle   uintptr
	savedPlacement winPlacement
}

var appWin desktopWindow

func setWindowFullscreen(enter bool) bool {
	appWin.mu.Lock()
	hwnd := appWin.hwnd
	wasFs := appWin.fullscreen
	if hwnd == 0 || enter == wasFs {
		appWin.mu.Unlock()
		return wasFs
	}

	gwlStyle := ^uintptr(15)   // GWL_STYLE (-16)
	gwlExStyle := ^uintptr(19) // GWL_EXSTYLE (-20)

	if enter {
		var wp winPlacement
		wp.Length = uint32(unsafe.Sizeof(wp))
		_, _, _ = procGetWindowPlacement.Call(hwnd, uintptr(unsafe.Pointer(&wp)))
		style, _, _ := procGetWindowLongPtrW.Call(hwnd, gwlStyle)
		exStyle, _, _ := procGetWindowLongPtrW.Call(hwnd, gwlExStyle)

		appWin.savedPlacement = wp
		appWin.savedStyle = style
		appWin.savedExStyle = exStyle
		appWin.fullscreen = true
		appWin.mu.Unlock()

		var mi winMonitorInfo
		mi.CbSize = uint32(unsafe.Sizeof(mi))
		hMon, _, _ := procMonitorFromWindow.Call(hwnd, monitorDefaultToNearest)
		ok, _, _ := procGetMonitorInfoW.Call(hMon, uintptr(unsafe.Pointer(&mi)))

		var x, y, w, h int32
		if ok != 0 {
			x = mi.RcMonitor.Left
			y = mi.RcMonitor.Top
			w = mi.RcMonitor.Right - mi.RcMonitor.Left
			h = mi.RcMonitor.Bottom - mi.RcMonitor.Top
		} else {
			scrW, _, _ := procGetSystemMetrics.Call(smCxScreen)
			scrH, _, _ := procGetSystemMetrics.Call(smCyScreen)
			w = int32(scrW)
			h = int32(scrH)
		}

		// Disable Win11 rounded corners so no 1px desktop gap shows in corners.
		var corner int32 = dwmwcDoNotRound
		_, _, _ = procDwmSetWindowAttr.Call(hwnd, dwmwaWindowCornerPreference, uintptr(unsafe.Pointer(&corner)), unsafe.Sizeof(corner))

		// Strip frame, caption, and WS_MAXIMIZE so Windows Shell recognizes true
		// monitor-covering fullscreen and hides the taskbar cleanly.
		newStyle := style &^ (wsCaption | wsThickFrame | wsMinimizeBox | wsMaximizeBox | wsSysMenu | wsMaximize)
		newExStyle := exStyle &^ (wsExDlgModalFrame | wsExWindowEdge | wsExClientEdge | wsExStaticEdge)
		_, _, _ = procSetWindowLongPtrW.Call(hwnd, gwlStyle, newStyle)
		_, _, _ = procSetWindowLongPtrW.Call(hwnd, gwlExStyle, newExStyle)
		_, _, _ = procSetWindowPos.Call(
			hwnd,
			0, // HWND_TOP
			uintptr(int(x)),
			uintptr(int(y)),
			uintptr(int(w)),
			uintptr(int(h)),
			swpNoOwnerZOrder|swpFrameChanged|swpShowWindow,
		)
		_, _, _ = procSetForegroundWindow.Call(hwnd)
		return true
	}

	// Exit fullscreen and restore exact previous window style & placement
	// (including maximized state if the user was maximized before entering).
	savedStyle := appWin.savedStyle
	savedExStyle := appWin.savedExStyle
	savedPlacement := appWin.savedPlacement
	appWin.fullscreen = false
	appWin.mu.Unlock()

	var corner int32 = dwmwcRound
	_, _, _ = procDwmSetWindowAttr.Call(hwnd, dwmwaWindowCornerPreference, uintptr(unsafe.Pointer(&corner)), unsafe.Sizeof(corner))

	_, _, _ = procSetWindowLongPtrW.Call(hwnd, gwlStyle, savedStyle&^wsMaximize)
	_, _, _ = procSetWindowLongPtrW.Call(hwnd, gwlExStyle, savedExStyle)
	if savedPlacement.Length == uint32(unsafe.Sizeof(savedPlacement)) {
		_, _, _ = procSetWindowPlacement.Call(hwnd, uintptr(unsafe.Pointer(&savedPlacement)))
	}
	_, _, _ = procSetWindowPos.Call(
		hwnd,
		0,
		0, 0, 0, 0,
		swpNoMove|swpNoSize|swpNoZOrder|swpNoOwnerZOrder|swpFrameChanged,
	)
	return false
}

func isWindowFullscreen() bool {
	appWin.mu.Lock()
	defer appWin.mu.Unlock()
	return appWin.fullscreen
}

func toggleWindowFullscreen() bool {
	return setWindowFullscreen(!isWindowFullscreen())
}

func applyDarkTitlebar(hwnd uintptr) {
	if hwnd == 0 {
		return
	}
	var dark int32 = 1
	_, _, _ = procDwmSetWindowAttr.Call(hwnd, dwmwaUseImmersiveDarkMode, uintptr(unsafe.Pointer(&dark)), unsafe.Sizeof(dark))
	_, _, _ = procDwmSetWindowAttr.Call(hwnd, dwmwaUseImmersiveDarkModeOld, uintptr(unsafe.Pointer(&dark)), unsafe.Sizeof(dark))
	var captionColor uint32 = darkColorRef
	_, _, _ = procDwmSetWindowAttr.Call(hwnd, dwmwaCaptionColor, uintptr(unsafe.Pointer(&captionColor)), unsafe.Sizeof(captionColor))
	var corner int32 = dwmwcRound
	_, _, _ = procDwmSetWindowAttr.Call(hwnd, dwmwaWindowCornerPreference, uintptr(unsafe.Pointer(&corner)), unsafe.Sizeof(corner))

	// Paint the native Win32 background dark (#080B12) so WebView2 never
	// flashes a bright white rectangle while booting.
	darkBrushOnce.Do(func() {
		if procCreateSolidBrush.Find() == nil {
			darkBgBrush, _, _ = procCreateSolidBrush.Call(darkColorRef)
		}
	})
	if darkBgBrush != 0 && procSetClassLongPtrW.Find() == nil {
		gclpHbrBackground := ^uintptr(9) // GCLP_HBRBACKGROUND (-10)
		_, _, _ = procSetClassLongPtrW.Call(hwnd, gclpHbrBackground, darkBgBrush)
		_, _, _ = procInvalidateRect.Call(hwnd, 0, 1)
	}
}

func applyWindowIcon(hwnd uintptr) {
	if hwnd == 0 {
		return
	}
	hInst, _, _ := procGetModuleHandleW.Call(0)
	if hInst == 0 {
		return
	}
	smW, _, _ := procGetSystemMetrics.Call(smCxSmIcon)
	smH, _, _ := procGetSystemMetrics.Call(smCySmIcon)
	bgW, _, _ := procGetSystemMetrics.Call(smCxIcon)
	bgH, _, _ := procGetSystemMetrics.Call(smCyIcon)
	if smW == 0 {
		smW, smH = 16, 16
	}
	if bgW == 0 {
		bgW, bgH = 32, 32
	}
	// Resource ID 1 is our embedded KinoWatch icon (from resource_windows_amd64.syso).
	if hSmall, _, _ := procLoadImageW.Call(hInst, 1, imageIcon, smW, smH, lrDefaultColor|lrShared); hSmall != 0 {
		_, _, _ = procSendMessageW.Call(hwnd, wmSetIcon, iconSmall, hSmall)
	}
	if hBig, _, _ := procLoadImageW.Call(hInst, 1, imageIcon, bgW, bgH, lrDefaultColor|lrShared); hBig != 0 {
		_, _, _ = procSendMessageW.Call(hwnd, wmSetIcon, iconBig, hBig)
	}
}

func scaledWindowSize(hwnd uintptr, logicalW, logicalH int) (int, int) {
	dpi := uintptr(96)
	if hwnd != 0 && procGetDpiForWindow.Find() == nil {
		if d, _, _ := procGetDpiForWindow.Call(hwnd); d >= 96 {
			dpi = d
		}
	} else if procGetDpiForSystem.Find() == nil {
		if d, _, _ := procGetDpiForSystem.Call(); d >= 96 {
			dpi = d
		}
	}
	w := int(uintptr(logicalW) * dpi / 96)
	h := int(uintptr(logicalH) * dpi / 96)

	scrW, _, _ := procGetSystemMetrics.Call(smCxScreen)
	scrH, _, _ := procGetSystemMetrics.Call(smCyScreen)
	if scrW > 0 {
		maxW := int(scrW) * 92 / 100
		if w > maxW {
			w = maxW
		}
	}
	if scrH > 0 {
		maxH := int(scrH) * 90 / 100
		if h > maxH {
			h = maxH
		}
	}
	return w, h
}

func centerWindow(hwnd uintptr, w, h int) {
	if hwnd == 0 {
		return
	}
	scrW, _, _ := procGetSystemMetrics.Call(smCxScreen)
	scrH, _, _ := procGetSystemMetrics.Call(smCyScreen)
	x := 0
	y := 0
	if int(scrW) > w {
		x = (int(scrW) - w) / 2
	}
	if int(scrH) > h {
		y = (int(scrH) - h) / 2
	}
	_, _, _ = procSetWindowPos.Call(hwnd, 0, uintptr(x), uintptr(y), uintptr(w), uintptr(h), swpNoZOrder|swpNoActivate)
}

func webviewDataDir() string {
	base, err := os.UserCacheDir()
	if err != nil || base == "" {
		base = os.TempDir()
	}
	dir := filepath.Join(base, "KinoWatchDesktop", "WebView2")
	_ = os.MkdirAll(dir, 0o755)
	return dir
}

// openDesktopWindow opens the native WebView2 desktop window (or focuses the
// existing one). If WebView2 cannot initialize on this system, it falls back
// to Edge app-mode (--app) and then to the default browser.
func openDesktopWindow(targetURL string) {
	appWin.mu.Lock()
	if appWin.running && appWin.hwnd != 0 {
		hwnd := appWin.hwnd
		appWin.mu.Unlock()
		iconic, _, _ := procIsIconic.Call(hwnd)
		if iconic != 0 {
			_, _, _ = procShowWindow.Call(hwnd, swRestore)
		} else {
			_, _, _ = procShowWindow.Call(hwnd, swShow)
		}
		_, _, _ = procSetForegroundWindow.Call(hwnd)
		return
	}
	appWin.running = true
	appWin.mu.Unlock()

	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()

		initW, initH := scaledWindowSize(0, 1400, 860)
		w := webview2.NewWithOptions(webview2.WebViewOptions{
			Debug:     false,
			AutoFocus: true,
			DataPath:  webviewDataDir(),
			WindowOptions: webview2.WindowOptions{
				Title:  "KinoWatch Desktop",
				Width:  uint(initW),
				Height: uint(initH),
				IconId: 1,
				Center: true,
			},
		})
		if w == nil {
			appWin.mu.Lock()
			appWin.running = false
			appWin.mu.Unlock()
			if !openEdgeAppWindow(targetURL) {
				openBrowser(targetURL)
			}
			return
		}

		hwnd := uintptr(w.Window())
		applyDarkTitlebar(hwnd)
		applyWindowIcon(hwnd)

		appWin.mu.Lock()
		appWin.wv = w
		appWin.hwnd = hwnd
		appWin.fullscreen = false
		appWin.mu.Unlock()

		// Expose native Win32 borderless fullscreen controls to WebView2 JS
		// (WebView2's built-in requestFullscreen only fills the client rect unless
		// the host HWND transitions to monitor-wide borderless fullscreen).
		_ = w.Bind("__kwSetFullscreen", func(enter bool) bool {
			return setWindowFullscreen(enter)
		})
		_ = w.Bind("__kwToggleFullscreen", func() bool {
			return toggleWindowFullscreen()
		})
		_ = w.Bind("__kwIsFullscreen", func() bool {
			return isWindowFullscreen()
		})
		w.Init(`(function() {
			window.__kwDesktop = true;
			function emitFs(state) {
				window.__kwFullscreenState = !!state;
				window.dispatchEvent(new CustomEvent("kw:fullscreen", { detail: { fullscreen: !!state } }));
			}
			window.addEventListener("keydown", function(e) {
				if (e.key === "F11") {
					e.preventDefault();
					if (typeof window.__kwToggleFullscreen === "function") {
						window.__kwToggleFullscreen().then(emitFs).catch(function(){});
					}
				}
			}, true);
			document.addEventListener("fullscreenchange", function() {
				var active = !!document.fullscreenElement;
				if (typeof window.__kwSetFullscreen === "function") {
					window.__kwSetFullscreen(active).then(emitFs).catch(function(){});
				}
			});
		})();`)

		w.SetTitle("KinoWatch Desktop")
		physW, physH := scaledWindowSize(hwnd, 1400, 860)
		if physW != initW || physH != initH {
			w.SetSize(physW, physH, webview2.HintNone)
			centerWindow(hwnd, physW, physH)
		}
		w.Navigate(targetURL)
		w.Run()
		w.Destroy()

		appWin.mu.Lock()
		appWin.wv = nil
		appWin.hwnd = 0
		appWin.running = false
		appWin.fullscreen = false
		appWin.mu.Unlock()
	}()
}

func closeDesktopWindow() {
	appWin.mu.Lock()
	wv := appWin.wv
	appWin.mu.Unlock()
	if wv != nil {
		wv.Terminate()
	}
}

func openEdgeAppWindow(targetURL string) bool {
	candidates := []string{
		`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`,
		`C:\Program Files\Microsoft\Edge\Application\msedge.exe`,
	}
	for _, exe := range candidates {
		if _, err := os.Stat(exe); err == nil {
			cmd := exec.Command(
				exe,
				"--app="+targetURL,
				"--window-size=1400,860",
				"--use-angle=d3d11",
				"--enable-gpu-rasterization",
				"--ignore-gpu-blocklist",
				"--enable-accelerated-video-decode",
			)
			if err := cmd.Start(); err == nil {
				return true
			}
		}
	}
	return false
}
