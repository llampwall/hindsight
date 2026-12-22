// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// The host's heartbeat watch over a shown match: the page beats about once a second while a
// match is ready and its picture gets frames (web gpuHeartbeat3d.ts, binding it3dGpuHeartbeat).
// When a GPU-process hang holds the page's main thread inside a GL call (four times on
// 2026-12-04, NVIDIA 32.0.16.2147, every one in nvwgf2umx under a D3D11 Flush), the beats stop;
// after gpuSilenceLimit the host ends its own GPU process, by PID with the parent check, instead
// of the picture sitting frozen until Chromium's watchdog kills it at about 93 s. The context
// loss that follows takes the faster recovery (window_gpu_relaunch_windows.go).
//
// It never fires when the page is legitimately silent:
//   - during a load, or off the match: the page beats disarmed (only a ready match arms it);
//   - window minimized or hidden: the page disarms when no window of it gives frames (the main
//     window hidden and the output window closed or hidden); the output window's frames keep
//     it beating while the main window is minimized;
//   - the PC sleeping: a watch tick that comes more than gpuTickGap late (the host itself did
//     not run) restarts the count from that tick;
//   - the page computing for a long time: its main thread's CPU time tells it from a page waiting
//     on the GPU (mainThreadLoad), and the count starts again;
//   - a debugger paused over the dev port: not told apart from a hang. Nothing on this machine
//     pauses the page (theater.mjs logpoint never pauses), the relaunch guard bounds a wrong fire
//     to one window recreation in gpuRelaunchEvery, and IT3D_GPU_HEARTBEAT=0 turns the watch off
//     for a debugging session.
// A second silence inside gpuRelaunchEvery does not end the GPU process again; it is only logged (no note:
// a box on screen could cover the output window or take focus while a stream is live).

import (
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// gpuSilenceLimit: the page's silence that counts as a hang. The longest legitimate silence
// measured while a match showed was 21.2 s (a late link, pkg76, 2026-12-04); hangs never ended
// on their own before the watchdog.
const gpuSilenceLimit = 30 * time.Second

// gpuTickGap: a watch tick this late means the host did not run (sleep, or the PC stalled), so
// the silence is not counted across it.
const gpuTickGap = 5 * time.Second

// gpuHeartbeatEnv turns the watch off when "0" (a developer pausing the page in a debugger).
const gpuHeartbeatEnv = "IT3D_GPU_HEARTBEAT"

type gpuHeartbeat struct {
	mu       sync.Mutex
	armed    bool
	last     time.Time
	lastTick time.Time
	matchID  string
	readyAt  time.Time
}

// gpuSilence is one fire: how long the page was silent, on which match, how long after ready.
type gpuSilence struct {
	silence    time.Duration
	matchID    string
	sinceReady time.Duration
}

// beat records the page's beat. armed: a match is ready and the picture gets frames.
// readyAtMs: when that match became ready (ms since the epoch, the page's clock), 0 unknown.
func (h *gpuHeartbeat) beat(now time.Time, armed bool, matchID string, readyAtMs float64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.armed, h.last, h.matchID = armed, now, matchID
	h.readyAt = time.Time{}
	if readyAtMs > 0 {
		h.readyAt = time.UnixMilli(int64(readyAtMs))
	}
}

// disarm stops the watch until the next armed beat (the window is being recreated).
func (h *gpuHeartbeat) disarm() {
	h.mu.Lock()
	h.armed = false
	h.mu.Unlock()
}

// check runs once per watch tick: it reports a silence of gpuSilenceLimit or more on an armed
// page once, and disarms (the next armed beat arms it again).
func (h *gpuHeartbeat) check(now time.Time) (gpuSilence, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.lastTick.IsZero() && now.Sub(h.lastTick) > gpuTickGap && h.last.Before(now) {
		h.last = now
	}
	h.lastTick = now
	if !h.armed || now.Sub(h.last) < gpuSilenceLimit {
		return gpuSilence{}, false
	}
	h.armed = false
	s := gpuSilence{silence: now.Sub(h.last), matchID: h.matchID}
	if !h.readyAt.IsZero() {
		s.sinceReady = now.Sub(h.readyAt)
	}
	return s, true
}

var appGpuHeartbeat gpuHeartbeat

var gpuHeartbeatOnce sync.Once

// startGpuHeartbeatWatch starts the watch once per run, unless IT3D_GPU_HEARTBEAT=0.
func startGpuHeartbeatWatch() {
	if os.Getenv(gpuHeartbeatEnv) == "0" {
		log.Printf("app window: GPU heartbeat watch off (%s=0)", gpuHeartbeatEnv)
		return
	}
	gpuHeartbeatOnce.Do(func() {
		go func() {
			t := time.NewTicker(time.Second)
			defer t.Stop()
			for range t.C {
				// The wall clock (no monotonic reading), so a sleep shows as a late tick.
				now := time.Now().Round(0)
				if s, fire := appGpuHeartbeat.check(now); fire {
					onGpuSilence(now, s)
				}
			}
		}()
	})
}

// restart counts the silence anew from now, still armed: the page was only busy.
func (h *gpuHeartbeat) restart(now time.Time) {
	h.mu.Lock()
	h.armed, h.last = true, now
	h.mu.Unlock()
}

// beatSince reports whether the page beat after t.
func (h *gpuHeartbeat) beatSince(t time.Time) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.last.After(t)
}

// appGpuStuck: a GPU process of this app outlived its end. No window opens again in this run.
var appGpuStuck atomic.Bool

// appWindowGiveUp hides the app window and ends its loop, whatever the page is doing (nil with no
// window); openWindowApp then tells the user.
var appWindowGiveUp atomic.Pointer[func()]

// appGpuEnding is held while a GPU process is being ended and waited for: the page asks for a new
// window as soon as it loses its context, and none may open before the answer.
var appGpuEnding sync.Mutex

// onGpuSilence logs the fire and ends the app's own GPU process, after writing a dump of it, unless
// the page is only busy computing or the relaunch guard would refuse the recovery. A GPU process
// that outlives its end closes the window.
func onGpuSilence(now time.Time, s gpuSilence) {
	line := fmt.Sprintf("app window: GPU heartbeat silent %.1f s (match %s, %.0f s after ready, driver %s)",
		s.silence.Seconds(), s.matchID, s.sinceReady.Seconds(), displayDriverVersions())
	browsers := webviewBrowserPIDs()
	if len(browsers) == 0 {
		log.Printf("%s; no WebView2 browser process of this app", line)
		return
	}
	// A long script silences the beat as well as a hang does: five healthy GPU processes were most
	// likely ended under one on 2026-12-21.
	renderers, _ := webviewChildren(browsers, "renderer")
	load, known := mainThreadLoad(renderers, pageBusyWindow)
	if appGpuHeartbeat.beatSince(now) {
		log.Printf("%s; the page answers again, so the GPU process is left alone", line)
		return
	}
	if known && load >= pageBusyShare {
		log.Printf("%s; the page is busy computing (its main thread ran %.0f%% of %s), so the GPU process is left alone", line, 100*load, pageBusyWindow)
		appGpuHeartbeat.restart(time.Now().Round(0))
		return
	}
	line += fmt.Sprintf("; the page's main thread ran %.0f%% of %s (read: %v)", 100*load, pageBusyWindow, known)
	if !appGpuRelaunchGuard.wouldAllow(now) {
		log.Printf("%s; a relaunch ran within %s, so the GPU process is left alone (Chromium's watchdog ends it)", line, gpuRelaunchEvery)
		return
	}
	pids, err := webviewChildren(browsers, "gpu-process")
	if err != nil || len(pids) == 0 {
		log.Printf("%s; no GPU process under the app's WebView2 browser processes %v (%v)", line, browsers, err)
		return
	}
	pid := pids[0]
	log.Printf("%s; writing a dump of the app's GPU process %d, then ending it", line, pid)
	if dir, err := appWindowDataDirNow(); err != nil {
		log.Printf("app window: no dump of GPU process %d: %v", pid, err)
	} else if path, err := dumpProcess(pid, filepath.Join(dir, logsDirName(), "gpu-hangs"), gpuDumpsKept, gpuDumpLimit, now); err != nil {
		log.Printf("app window: no dump of GPU process %d: %v", pid, err)
	} else {
		log.Printf("app window: GPU process %d dumped to %s", pid, filepath.Base(path))
	}
	if appGpuHeartbeat.beatSince(now) {
		log.Printf("app window: the page answers again, so GPU process %d is left alone", pid)
		return
	}
	appGpuEnding.Lock()
	defer appGpuEnding.Unlock()
	gone, err := endProcess(pid, gpuEndWait)
	switch {
	case err != nil:
		log.Printf("app window: ending GPU process %d failed: %v", pid, err)
	case gone:
		log.Printf("app window: ended the app's GPU process %d", pid)
	default:
		gpuProcessStuck([]uint32{pid})
	}
}

// gpuProcessStuck: the GPU process is still there after its end. The window closes for good.
func gpuProcessStuck(pids []uint32) {
	appGpuStuck.Store(true)
	log.Printf("app window: GPU process %v still there %s after its end; closing the app, the PC needs a restart", pids, gpuEndWait)
	if giveUp := appWindowGiveUp.Load(); giveUp != nil {
		(*giveUp)()
	}
}

// endProcess ends a process and reports whether it was gone within `limit`.
func endProcess(pid uint32, limit time.Duration) (gone bool, err error) {
	h, err := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, pid)
	if err != nil {
		return false, err
	}
	defer windows.CloseHandle(h)
	if err := windows.TerminateProcess(h, 1); err != nil {
		return false, err
	}
	return len(processesGone(map[uint32]windows.Handle{pid: h}, limit)) == 0, nil
}

// processCommandLine reads a process's command line (NtQueryInformationProcess,
// ProcessCommandLineInformation: a UNICODE_STRING followed by its characters).
func processCommandLine(h windows.Handle) (string, error) {
	buf := make([]byte, 8192)
	for {
		var n uint32
		err := windows.NtQueryInformationProcess(h, windows.ProcessCommandLineInformation, unsafe.Pointer(&buf[0]), uint32(len(buf)), &n)
		if err == nil {
			us := (*windows.NTUnicodeString)(unsafe.Pointer(&buf[0]))
			return us.String(), nil
		}
		if n > uint32(len(buf)) && n < 1<<20 {
			buf = make([]byte, n)
			continue
		}
		return "", err
	}
}

// displayDriverVersions: each display adapter's name and driver version (NVIDIA's marketing version
// beside it), from the host's machine info read once at startup (system_info.go).
func displayDriverVersions() string {
	var out []string
	for _, a := range appSystemInfo().Adapters {
		s := a.Name + " " + a.Driver
		if a.Nvidia != "" {
			s += " (" + a.Nvidia + ")"
		}
		out = append(out, s)
	}
	if len(out) == 0 {
		return "unknown"
	}
	return strings.Join(out, "; ")
}
