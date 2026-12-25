// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// The window's WebView2 browser process can crash while the window is open, and the app then ran on
// with nothing in its window and nothing in the log. Seen six times by 2026-12-24, 5 to 9 s after a
// launch: RivaTuner Statistics Server's hook (RTSSHooks64.dll 7.3.5) faults inside the browser process
// as it makes a window. The window is made again, on the same path as after a GPU-process restart
// (window_gpu_relaunch_windows.go).

import (
	"sync"
	"time"

	"golang.org/x/sys/windows"
)

const (
	windowLostMax   = 3 // windows made again within windowLostEvery; the next loss ends the app
	windowLostEvery = 10 * time.Minute

	windowLostText = "Window crashed repeatedly. Try closing overlay apps (RivaTuner, MSI Afterburner)."
)

// windowLostGuard bounds how often a lost window is made again.
type windowLostGuard struct {
	mu    sync.Mutex
	times []time.Time
}

// allow records a loss at now and reports whether the window may be made again.
func (g *windowLostGuard) allow(now time.Time) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	kept := g.times[:0]
	for _, t := range g.times {
		if now.Sub(t) < windowLostEvery {
			kept = append(kept, t)
		}
	}
	g.times = kept
	if len(g.times) >= windowLostMax {
		return false
	}
	g.times = append(g.times, now)
	return true
}

var appWindowLostGuard windowLostGuard

var procIsWindow = windows.NewLazySystemDLL("user32.dll").NewProc("IsWindow")

// watchBrowserExit calls lost once when one of the browser processes ends, unless stop runs first.
// stop returns after the watch has ended, so lost is never called after it.
func watchBrowserExit(browsers []uint32, lost func(pid, code uint32)) (stop func()) {
	open := openForWait(browsers)
	done, ended := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(ended)
		defer closeHandles(open)
		for {
			select {
			case <-done:
				return
			case <-time.After(250 * time.Millisecond):
			}
			for pid, h := range open {
				if r, err := windows.WaitForSingleObject(h, 0); err != nil || r != windows.WAIT_OBJECT_0 {
					continue
				}
				var code uint32
				_ = windows.GetExitCodeProcess(h, &code)
				lost(pid, code)
				return
			}
		}
	}()
	return func() { close(done); <-ended }
}
