// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/binary"
	"errors"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"time"

	webview "github.com/webview/webview_go"
	"golang.org/x/sys/windows"
)

func init() {
	// The webview's window and its message loop must live on the main OS thread for the
	// whole process lifetime.
	runtime.LockOSThread()
	// DPI awareness is declared in app.manifest (PerMonitorV2) and, as defense in depth,
	// set at runtime by webview_go's own window creation if the manifest did not already
	// set it. The previous binding (go-webview2) crashed WebView2 controller creation
	// under any DPI-aware state (see third_party/README.md); this one is the official
	// webview library, which is per-monitor DPI aware by design.
}

// webviewUserDataFolder is the ONE fixed user data folder of the app window's WebView2
// runtime. It is never a temporary or per-launch folder: a fresh Chromium profile on this
// machine triggers a Windows blank-password logon check that can lock the owner out.
func webviewUserDataFolder() string {
	local := os.Getenv("LOCALAPPDATA")
	if local == "" {
		if home, err := os.UserHomeDir(); err == nil {
			local = home
		}
	}
	// A variant build has its own profile (variant.go): two apps on one profile would share a
	// browser process and its window placement.
	return filepath.Join(local, "infinite-theater-3d", "webview2"+variantSuffix())
}

// webviewDefaultArguments keeps a render at full speed when the window is not focused, so an
// export does not slow down while the user looks at another window, gives both of Chromium's
// shader stores storeKB (webviewShaderStoreKB), and offers the draw call the map is sent with
// (webviewPieceStreamArgument).
func webviewDefaultArguments(storeKB int) string {
	size := strconv.Itoa(storeKB)
	return "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows" +
		" --gpu-disk-cache-size-kb=" + size + " --gpu-program-cache-size-kb=" + size + " " + webviewPieceStreamArgument
}

// webviewPieceStreamArgument makes Chromium offer its draft WebGL extensions to the page: the
// map's pieces are drawn with one of them, WEBGL_multi_draw_instanced_base_vertex_base_instance
// (pieceStream3d.ts; docs/FRAME-RATE.md section 19). Without it the page draws them the old way.
const webviewPieceStreamArgument = "--enable-webgl-draft-extensions"

// webviewShaderStoreKB raises Chromium's GPU program caches from their 6 MB default
// (gpu/config/gpu_preferences.h kDefaultMaxProgramCacheMemoryBytes, which also sizes the
// on-disk GPUCache). One match links 270-350 programs (21-29 MB of GLSL); at 6 MB the
// window's GPUCache sat full and evicted as each map compiled (2026-11-30: a first Empyrean
// open spent 130 s compiling, and the cache shrank from 11.4 to 10.7 MB afterwards), so a
// map opened again recompiled.
//
// THE TWO SIZES ARE EQUAL ON PURPOSE. At a start the GPU process reads the whole store from disk
// into memory, whatever the memory limit, newest entry first; each one read goes to the front of
// its list, so the newest end up last. The first program compiled after that cuts the memory down
// to its limit from the back: the newest go first (Chromium 159, passthrough_program_cache.cc
// LoadProgram and TrimLocked, backend_impl.cc OpenNextEntryImpl). With 1 GB on disk and 256 MB in
// memory, one new shader made nearly every program of the current build compile again, at each
// start (2026-12-25: opens of 205 and 244 s with 640 to 800 s of the GPU process's processor time,
// on a build whose programs were all in the store). The entries are a third larger on disk
// (base64), so at equal limits memory always holds them all.
// 512 MB is about 8,000 programs; one map at one quality links about 450.
const webviewShaderStoreKB = 512 * 1024

// shaderStoreKB is the two stores' limit for this start: webviewShaderStoreKB, or 64 MB under what
// the store in userDataFolder holds while that is more (the builds before 2026-12-25 allowed 1 GB).
// Chromium throws a store away WHOLE when it holds over 80 MB more than its limit (159,
// backend_impl.cc CheckIndex); one a little over is trimmed, oldest first. The first start with the
// lower limit lost every program that way (2026-12-25: opens of 449 and 386 s). So a large store
// comes down 64 MB a start and stays useful all the way.
func shaderStoreKB(userDataFolder string) int {
	f, err := os.Open(filepath.Join(userDataFolder, "EBWebView", "Default", "GPUCache", "index"))
	if err != nil {
		return webviewShaderStoreKB
	}
	defer f.Close()
	// The head of the store's index (net/disk_cache/blockfile/disk_format.h, IndexHeader).
	var head struct {
		Magic, Version uint32
		_              [10]int32
		Bytes          int64
	}
	if binary.Read(f, binary.LittleEndian, &head) != nil || head.Magic != 0xC103CAC3 {
		return webviewShaderStoreKB
	}
	return int(min(max(head.Bytes>>10-64*1024, webviewShaderStoreKB), 2*webviewShaderStoreKB))
}

// applyWebViewEnvDefaults sets the WebView2 environment variables the app window needs
// (the runtime reads them when it starts). A value the user already set is never
// overwritten.
func applyWebViewEnvDefaults() {
	if os.Getenv("WEBVIEW2_USER_DATA_FOLDER") == "" {
		_ = os.Setenv("WEBVIEW2_USER_DATA_FOLDER", webviewUserDataFolder())
	}
	if os.Getenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") == "" {
		// The variable (IT3D_DEVTOOLS_PORT_<ID> for a variant build) wins over the build's default.
		portText := variantEnv(devToolsPortEnv)
		if portText == "" {
			portText = VariantDevToolsPort
		}
		_ = os.Setenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", webviewBrowserArgs(portText, appGPUAdapter(), shaderStoreKB(os.Getenv("WEBVIEW2_USER_DATA_FOLDER"))))
	}
}

// webviewBrowserArgs is the app's WebView2 browser arguments: the defaults with shader stores of
// storeKB, the DevTools port when portText is one, and --use-adapter-luid when --gpu-adapter or
// IT3D_GPU_ADAPTER resolved to one adapter (gpu_adapter.go). Nothing is added for an unset or
// unresolved adapter.
func webviewBrowserArgs(portText string, gpu gpuAdapterChoice, storeKB int) string {
	args := webviewDefaultArguments(storeKB)
	if port, err := strconv.Atoi(portText); err == nil && port > 0 && port < 65536 {
		args += " --remote-debugging-port=" + strconv.Itoa(port)
	}
	if luid := useAdapterLuidArg(gpu); luid != "" {
		args += " " + luid
	}
	if extra := os.Getenv(browserArgsEnv); extra != "" {
		args += " " + extra
	}
	return args
}

// openWindow opens url in the app's own window (titled appDisplayName, 1920x1080,
// resizable) and blocks until the window closes. It is a variable so tests replace it; no
// test ever opens a real window.
var openWindow = openWindowApp

// appWindowTitle is the app window's title: the display name and the version, so the build in
// use is always on screen (two builds can be installed side by side).
func appWindowTitle() string {
	return appTitleName() + " " + Version
}

const (
	appWindowWidth  = 1920
	appWindowHeight = 1080
)

func openWindowApp(url string) error {
	applyWebViewEnvDefaults()
	appOrigin := originOf(url)
	// The remembered placement always wins; with none, the DPI-aware 16:9 default
	// (defaultWindowPlacement).
	placement, ok := loadWindowPlacement()
	if !ok {
		placement = defaultWindowPlacement()
	}
	address := appWindowURL(url, Version)
	initJS := ""
	// The watch over a shown match's heartbeat (window_gpu_heartbeat_windows.go).
	startGpuHeartbeatWatch()
	job := tieWindow()
	defer func() { job.letGo() }()
	for {
		relaunch, err := openWindowOnce(address, appOrigin, placement, initJS, job)
		if appGpuStuck.Load() {
			messageBoxText(gpuStuckText)
			return nil
		}
		if err != nil || relaunch == nil {
			return err
		}
		if relaunch.lost && !appWindowLostGuard.allow(time.Now()) {
			messageBoxText(windowLostText)
			return nil
		}
		// The GPU process restarted (window_gpu_relaunch_windows.go): the same window again, in
		// a new browser process, at the page's address and place.
		gone := waitWebViewBrowserExit(relaunch.browsers, 20*time.Second)
		stuck := processesGone(relaunch.gpu, gpuEndWait)
		closeHandles(relaunch.gpu)
		appGpuEnding.Lock() // the watch's own wait, for one no longer listed under the browser
		appGpuEnding.Unlock()
		if len(stuck) > 0 {
			gpuProcessStuck(stuck)
		}
		if appGpuStuck.Load() {
			messageBoxText(gpuStuckText)
			return nil
		}
		if relaunch.lost {
			log.Print("app window: made again after its browser process ended")
		} else {
			log.Printf("app window: graphics process restarted; window recreated (old browser process %v exited: %v)", relaunch.browsers, gone)
		}
		// A job that held one browser refuses the next (access denied): the new window gets its own.
		// What a crashed browser left running ends with the old one.
		if relaunch.lost {
			job.end()
		} else {
			job.letGo()
		}
		job = tieWindow()
		address = relaunch.href
		if relaunch.placement.Width > 0 && relaunch.placement.Height > 0 {
			placement = relaunch.placement
		}
		initJS = gpuResumeInitJS(relaunch.resume, strconv.FormatInt(time.Now().UnixNano(), 36))
	}
}

// openWindowOnce opens one app window at address and runs it until it closes (nil) or the page
// asks for a new window after a GPU-process restart (the request, the window already destroyed).
func openWindowOnce(address, appOrigin string, placement windowPlacement, initJS string, job *windowJob) (*gpuRelaunch, error) {

	// webview_go has no window-options struct: the title and the placement (size and
	// position, or maximized) are set right after creation instead of passed to it. The
	// data path is not a parameter of this library either; it reads
	// WEBVIEW2_USER_DATA_FOLDER itself (applyWebViewEnvDefaults set it above), per the
	// LOCAL-CHANGE in third_party/webview_go/libs/webview/include/webview.h.
	w := webview.New(false)
	if w == nil {
		return nil, errors.New("the WebView2 runtime could not create the app window")
	}
	w.SetTitle(appWindowTitle())
	hwnd := windows.Handle(w.Window())
	// The browser process exists once New returns; what it starts later joins the job by itself.
	if job != nil {
		browsers := webviewBrowserPIDs()
		if err := job.hold(browsers); err != nil {
			log.Printf("app window: browser process %v is not tied to the app: %v", browsers, err)
		}
	}
	giveUp := func() {
		w.Dispatch(func() {
			_, _, _ = procShowWindow.Call(uintptr(hwnd), swHide)
			if out := outputWindow(); out != 0 {
				_, _, _ = procShowWindow.Call(uintptr(out), swHide)
			}
			w.Terminate()
		})
	}
	appWindowGiveUp.Store(&giveUp)
	defer appWindowGiveUp.Store(nil)
	// webview_go's window class loads the generic system icon (IDI_APPLICATION), not the
	// exe's own; set the real one explicitly. See window_icon_windows.go.
	setAppWindowIcon(hwnd)
	applyWindowPlacement(hwnd, placement)
	w.Init(externalLinksJS)
	w.Init(acceleratorJS)
	bound := func(u string) error { return openExternalURL(u, appOrigin) }
	if err := w.Bind("it3dOpenExternal", bound); err != nil {
		w.Destroy()
		return nil, err
	}
	fullScreen := &fullScreenState{}
	guard := &closeGuard{}
	// The page reports an export running (or ending) on the it3dExportBusy binding; a
	// WM_CLOSE while it runs then asks before closing.
	if err := w.Bind("it3dExportBusy", guard.setBusy); err != nil {
		w.Destroy()
		return nil, err
	}
	// The drawer's Resolution setting asks for the room its fixed-size view needs (device px).
	grow := func(dw, dh int) { w.Dispatch(func() { growWindow(hwnd, int32(dw), int32(dh)) }) }
	if err := w.Bind("it3dGrowWindow", grow); err != nil {
		w.Destroy()
		return nil, err
	}
	// The picture's own window, opened by the page (window_output_windows.go): framed on its call.
	frameOutput := func() { w.Dispatch(frameOutputWindow) }
	if err := w.Bind("it3dOutputFrame", frameOutput); err != nil {
		w.Destroy()
		return nil, err
	}
	// Its full screen: answers whether it is full screen after the call. Called directly: a binding
	// runs on the UI thread already (webview_go's callback is synchronous in the webview's message
	// handler), so waiting here on a Dispatch would deadlock.
	if err := w.Bind("it3dOutputFullscreen", setOutputFullScreen); err != nil {
		w.Destroy()
		return nil, err
	}
	// The Match storage panel's restart closes the window the way its X does (serve_matchstore.go),
	// and its folder picker is owned by it.
	appWindowClose = func() { _, _, _ = procPostMessageW.Call(uintptr(hwnd), wmClose, 0, 0) }
	appWindowHandle = uintptr(hwnd)
	installAppWindowMenu(w, menuActions{
		closing: closeOutputWindow,
		openDataFolder: func() error {
			dir, err := appWindowDataDirNow()
			if err != nil {
				return err
			}
			return openInExplorer(dir)
		},
		openLog: func() error {
			dir, err := appWindowDataDirNow()
			if err != nil {
				return err
			}
			logDir := filepath.Join(dir, logsDirName())
			logFile := filepath.Join(logDir, serverLogName)
			if _, statErr := os.Stat(logFile); statErr == nil {
				return openInExplorer(logFile)
			}
			return openInExplorer(logDir)
		},
		exit: func() {
			// WM_CLOSE on the original procedure: the same close a click on the title
			// bar's X would take, so the server shuts down exactly as today.
			_, _, _ = procPostMessageW.Call(uintptr(hwnd), wmClose, 0, 0)
		},
		// The page's home screen opens its Match storage panel on this route (HomeScreen).
		matchStorage: func() { w.Eval("location.hash = '#/?storage=1'") },
		fullScreen:   func() { fullScreen.toggle(hwnd) },
		reload:       func() { w.Eval("location.reload()") },
		github:       func() error { return openBrowser(githubURL) },
		checkUpdates: func() { showCheckUpdates() },
		reportIssue:  func() error { return openReportIssue() },
		about:        func() { showAboutBox() },
	}, guard)
	// After a GPU-process restart the page asks for a new window (window_gpu_relaunch_windows.go):
	// at most once in gpuRelaunchEvery, else it answers false and the page reloads itself as before.
	var relaunch *gpuRelaunch
	restart := func(href, resume string) bool {
		if appGpuStuck.Load() || !gpuRelaunchRequest(href, resume, appOrigin) || !appGpuRelaunchGuard.allow(time.Now()) {
			return false
		}
		w.Dispatch(func() {
			// No watch while the window is recreated; the reopened match arms it at ready.
			appGpuHeartbeat.disarm()
			relaunch = &gpuRelaunch{href: href, resume: resume, placement: captureWindowPlacement(hwnd)}
			closeOutputWindow()
			w.Terminate()
		})
		return true
	}
	if err := w.Bind("it3dGpuRestart", restart); err != nil {
		w.Destroy()
		return nil, err
	}
	// The page's heartbeat while a match shows (web gpuHeartbeat3d.ts).
	heartbeat := func(armed bool, matchID string, readyAtMs float64) {
		appGpuHeartbeat.beat(time.Now().Round(0), armed, matchID, readyAtMs)
	}
	if err := w.Bind("it3dGpuHeartbeat", heartbeat); err != nil {
		w.Destroy()
		return nil, err
	}
	if initJS != "" {
		w.Init(initJS)
	}
	w.Navigate(address)
	stopWatch := watchBrowserExit(webviewBrowserPIDs(), func(pid, code uint32) {
		w.Dispatch(func() {
			if open, _, _ := procIsWindow.Call(uintptr(hwnd)); open == 0 || relaunch != nil {
				return // the window is closing, or already being made again
			}
			log.Printf("app window: its browser process %d ended by itself (code %#x)", pid, code)
			appGpuHeartbeat.disarm()
			relaunch = &gpuRelaunch{href: address, placement: captureWindowPlacement(hwnd), lost: true}
			closeOutputWindow()
			w.Terminate()
		})
	})
	w.Run() // returns when the window closes, or at the relaunch's Terminate
	stopWatch()
	if relaunch != nil {
		// The browser processes serving this window, taken while it exists: the wait for them to
		// exit must not start from a list taken before the first window had any (4067d153 did, so
		// its new window joined the old browser, 2026-12-04 live test).
		relaunch.browsers = webviewBrowserPIDs()
		gpu, _ := webviewChildren(relaunch.browsers, "gpu-process")
		relaunch.gpu = openForWait(gpu)
		w.Destroy()
		return relaunch, nil
	}
	return nil, nil
}
