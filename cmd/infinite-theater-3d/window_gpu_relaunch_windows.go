// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// The app window is recreated after the GPU process restarted, so the reopened match runs in a
// new WebView2 browser process. In the old one, Chromium no longer used its GPU program cache
// after the GPU process died with a compile in flight (`GpuHostImpl::OnProcessCrashed`), so every
// later open in that session compiled every program again: 143-164 s instead of 44-84 s
// (2026-12-04, two GPU-process hangs; no GPUCache write for the rest of each session, writes back
// at the next launch). The page asks for it (it3dGpuRestart, web gpuRecovery3d.ts) when its WebGL
// context comes back; the server, its session caches and the DevTools port stay as they are.

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// gpuRelaunch is what the page asked for: the address to reopen, its resume (gpuRecovery3d's
// GpuResume as JSON, "" for none) and the window's place to keep.
type gpuRelaunch struct {
	href      string
	resume    string
	placement windowPlacement
	// browsers: the old window's WebView2 browser processes, to wait out before the new window.
	browsers []uint32
	// gpu: that window's GPU processes, open to wait on: no new window while one is still there.
	gpu map[uint32]windows.Handle
	// lost: the browser process ended by itself (window_lost_windows.go), no request of the page's.
	lost bool
}

// gpuRelaunchEvery: at most one automatic window relaunch in this long; a second restart inside it
// takes the page's plain reload instead (no relaunch loop).
const gpuRelaunchEvery = 10 * time.Minute

// gpuResumeMaxBytes bounds the resume the page hands over (a few hundred bytes in practice).
const gpuResumeMaxBytes = 64 << 10

// gpuResumeKey is gpuRecovery3d.ts RESUME_KEY: the new page reads the resume from there.
const gpuResumeKey = "it3d:gpu-resume"

type gpuRelaunchGuard struct {
	mu   sync.Mutex
	last time.Time
}

// allow records a relaunch at now unless one ran within gpuRelaunchEvery.
func (g *gpuRelaunchGuard) allow(now time.Time) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.last.IsZero() && now.Sub(g.last) < gpuRelaunchEvery {
		return false
	}
	g.last = now
	return true
}

// wouldAllow reports whether allow would accept a relaunch at now, without recording one.
func (g *gpuRelaunchGuard) wouldAllow(now time.Time) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.last.IsZero() || now.Sub(g.last) >= gpuRelaunchEvery
}

var appGpuRelaunchGuard gpuRelaunchGuard

// gpuRelaunchRequest checks the page's request: the same origin as the app and a bounded resume.
func gpuRelaunchRequest(href, resume, appOrigin string) bool {
	if appOrigin == "" || originOf(href) != appOrigin || !strings.HasPrefix(href, appOrigin) {
		return false
	}
	return len(resume) <= gpuResumeMaxBytes
}

// gpuResumeInitJS is the script the new window runs before the page's own: the resume goes into
// sessionStorage (where gpuRecovery3d reads it), once. A later reload of that window finds the
// nonce key and leaves the storage alone, so it does not jump back to the old place.
func gpuResumeInitJS(resume, nonce string) string {
	if resume == "" {
		return ""
	}
	value, _ := json.Marshal(resume)
	key, _ := json.Marshal(gpuResumeKey)
	applied, _ := json.Marshal("it3d:gpu-relaunch-applied:" + nonce)
	return fmt.Sprintf(`(function(){try{var s=window.sessionStorage;if(s.getItem(%s))return;s.setItem(%s,'1');s.setItem(%s,%s);}catch(e){}})();`,
		applied, applied, key, value)
}

// webviewBrowserPIDs: the WebView2 browser processes this process started (its own children named
// msedgewebview2.exe; the renderer and GPU processes are their children, not ours).
func webviewBrowserPIDs() []uint32 {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil
	}
	defer windows.CloseHandle(snap)
	self := uint32(os.Getpid())
	var out []uint32
	var e windows.ProcessEntry32
	e.Size = uint32(unsafe.Sizeof(e))
	for err = windows.Process32First(snap, &e); err == nil; err = windows.Process32Next(snap, &e) {
		if e.ParentProcessID == self && strings.EqualFold(windows.UTF16ToString(e.ExeFile[:]), "msedgewebview2.exe") {
			out = append(out, e.ProcessID)
		}
	}
	return out
}

var (
	procPeekMessageW     = windows.NewLazySystemDLL("user32.dll").NewProc("PeekMessageW")
	procTranslateMessage = windows.NewLazySystemDLL("user32.dll").NewProc("TranslateMessage")
	procDispatchMessageW = windows.NewLazySystemDLL("user32.dll").NewProc("DispatchMessageW")
)

type winMsg struct {
	Hwnd     uintptr
	Message  uint32
	WParam   uintptr
	LParam   uintptr
	Time     uint32
	Pt       struct{ X, Y int32 }
	LPrivate uint32
}

const (
	pmRemove = 0x0001
	wmQuit   = 0x0012
)

// pumpWindowMessages runs this thread's pending messages (the closing WebView2 controller finishes
// through them) and drops WM_QUIT: destroying the old window posts one (webview.h
// on_window_destroyed), which would otherwise end the new window's Run at once.
func pumpWindowMessages() {
	var m winMsg
	for {
		r, _, _ := procPeekMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0, pmRemove)
		if r == 0 {
			return
		}
		if m.Message == wmQuit {
			continue
		}
		_, _, _ = procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		_, _, _ = procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
}

// waitWebViewBrowserExit pumps messages until the old browser process is gone (a window made while
// it lives would join it, cache state and all), at most timeout. It reports whether it went.
func waitWebViewBrowserExit(before []uint32, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		pumpWindowMessages()
		alive := false
		now := webviewBrowserPIDs()
		for _, p := range before {
			if containsPID(now, p) {
				alive = true
				break
			}
		}
		if !alive {
			pumpWindowMessages()
			return true
		}
		if time.Now().After(deadline) {
			pumpWindowMessages()
			return false
		}
		time.Sleep(50 * time.Millisecond)
	}
}
