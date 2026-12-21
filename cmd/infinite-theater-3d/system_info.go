// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// system_info.go — WHICH MACHINE A REPORT RAN ON: the display adapters with their driver versions
// and the Windows build, read once by the host (system_info_windows.go), plus what the page says it
// renders on (the WebGL renderer string, which names the adapter ANGLE uses) and the WebView2
// runtime it runs in. Every load report and freeze record carries it as `system`, so a report from
// another user names its driver (docs/DRIVERS.md). Hardware and version strings only: no machine
// name, user name or path.

import (
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
)

// systemAdapter is one display adapter. Nvidia: the marketing version (621.47) when the vendor is
// NVIDIA. Active: the page's renderer string names it (the adapter the viewer draws on).
type systemAdapter struct {
	Name   string `json:"name"`
	Vendor string `json:"vendor,omitempty"`
	Driver string `json:"driver"`
	Nvidia string `json:"nvidia,omitempty"`
	Active bool   `json:"active,omitempty"`
}

// hostSystem is what the host reads of the machine, once.
type hostSystem struct {
	Adapters     []systemAdapter
	WindowsBuild string
}

// systemBlock is a record's `system` object.
type systemBlock struct {
	Adapters     []systemAdapter `json:"adapters"`
	WindowsBuild string          `json:"windowsBuild,omitempty"`
	WebView2     string          `json:"webview2,omitempty"`
	Renderer     string          `json:"renderer,omitempty"`
	// Build: the running build and its IT3D_ switches (build_identity.go); set by the records,
	// absent in records older than it.
	Build *buildIdentity `json:"build,omitempty"`
}

// withBuild is b with the running build stamped on it.
func (b *systemBlock) withBuild() *systemBlock {
	id := appBuildIdentity()
	b.Build = &id
	return b
}

// pageSystem is what the page posts: its WebView2 version and its WebGL renderer string.
type pageSystem struct {
	WebView2 string `json:"webview2"`
	Renderer string `json:"renderer"`
}

// appSystemInfo: the host's machine info, read at the first ask and kept (remote_routes.go asks at
// startup). The GPU heartbeat's log line reads its drivers from here (window_gpu_heartbeat_windows.go).
var appSystemInfo = sync.OnceValue(readHostSystem)

// isNvidia: the adapter's vendor or name says NVIDIA.
func isNvidia(vendor, name string) bool {
	return strings.Contains(strings.ToUpper(vendor), "NVIDIA") || strings.Contains(strings.ToUpper(name), "NVIDIA")
}

// nvidiaVersion derives NVIDIA's marketing version from its Windows driver string: the last five
// digits, 32.0.16.2147 -> 621.47. "" when the string is not four dot-separated numbers.
func nvidiaVersion(driver string) string {
	parts := strings.Split(strings.TrimSpace(driver), ".")
	if len(parts) != 4 {
		return ""
	}
	digits := ""
	for _, p := range parts {
		if p == "" {
			return ""
		}
		for _, r := range p {
			if r < '0' || r > '9' {
				return ""
			}
		}
		digits += p
	}
	if len(parts[3]) != 4 || len(digits) < 5 {
		return ""
	}
	last := digits[len(digits)-5:]
	return last[:3] + "." + last[3:]
}

// newSystemBlock joins the host's info and the page's, marking the adapter the renderer names.
func newSystemBlock(host hostSystem, page pageSystem) *systemBlock {
	b := &systemBlock{WindowsBuild: host.WindowsBuild, WebView2: page.WebView2, Renderer: page.Renderer, Adapters: []systemAdapter{}}
	renderer := strings.ToUpper(page.Renderer)
	for _, a := range host.Adapters {
		a.Active = renderer != "" && a.Name != "" && strings.Contains(renderer, strings.ToUpper(a.Name))
		b.Adapters = append(b.Adapters, a)
	}
	return b
}

// nvidiaRecommended: the NVIDIA driver the app is measured good on (621.47, docs/DRIVERS.md), as
// the last five digits of the Windows driver string. Older ones froze for seconds after a match
// showed (610.88: shader work after ready on one core).
const nvidiaRecommended = 62147

// fakeNvidiaDriverEnv: a dev override. Set to a Windows driver string (IT3D_FAKE_NVIDIA_DRIVER=
// 32.0.16.1088), it replaces every NVIDIA driver the reader found (system_info_windows.go) for the
// loading screen's driver line only, so the line can be seen on a PC with a current driver. The
// reports keep the real drivers.
const fakeNvidiaDriverEnv = "IT3D_FAKE_NVIDIA_DRIVER"

// driverNotice is `GET /api/system`: the oldest NVIDIA driver's version and whether it is older
// than the recommended one (null with no NVIDIA adapter or no readable driver string).
type driverNotice struct {
	NvidiaDriver    string `json:"nvidiaDriver,omitempty"`
	NvidiaDriverOld *bool  `json:"nvidiaDriverOld"`
	// Build: the running build (build_identity.go), as the server log's start line and every load
	// report name it, so `theater.mjs state` and `who` read the live build, not the last report's.
	Build *buildIdentity `json:"build,omitempty"`
	// Pid: this server's own process, the app's host (it listens on the server port; WebView2 is
	// its child), so `theater.mjs state` names the app without a process-table read.
	Pid int `json:"pid,omitempty"`
}

// nvidiaDriverOld: the oldest of `drivers` (Windows driver strings of NVIDIA adapters) and whether
// it is older than 621.47. Malformed strings are skipped; none readable is ("", nil).
func nvidiaDriverOld(drivers []string) (string, *bool) {
	oldest, version := 0, ""
	for _, d := range drivers {
		v := nvidiaVersion(d)
		if v == "" {
			continue
		}
		n, err := strconv.Atoi(strings.Replace(v, ".", "", 1))
		if err != nil {
			continue
		}
		if version == "" || n < oldest {
			oldest, version = n, v
		}
	}
	if version == "" {
		return "", nil
	}
	old := oldest < nvidiaRecommended
	return version, &old
}

// driverNoticeOf: the notice for the host's adapters; `fake` (the env override) replaces them.
func driverNoticeOf(host hostSystem, fake string) driverNotice {
	var drivers []string
	if fake = strings.TrimSpace(fake); fake != "" {
		drivers = []string{fake}
	} else {
		for _, a := range host.Adapters {
			if isNvidia(a.Vendor, a.Name) {
				drivers = append(drivers, a.Driver)
			}
		}
	}
	v, old := nvidiaDriverOld(drivers)
	return driverNotice{NvidiaDriver: v, NvidiaDriverOld: old}
}

// handleSystem answers `GET /api/system` (the loading screen's driver line, hostSystem3d.ts).
func (h serverHandlers) handleSystem(w http.ResponseWriter, r *http.Request) {
	n := driverNoticeOf(appSystemInfo(), os.Getenv(fakeNvidiaDriverEnv))
	id := appBuildIdentity()
	n.Build = &id
	n.Pid = os.Getpid()
	writeJSON(w, http.StatusOK, n)
}

// adapterOf builds one adapter from its registry strings.
func adapterOf(name, vendor, driver string) systemAdapter {
	a := systemAdapter{Name: name, Vendor: vendor, Driver: driver}
	if isNvidia(vendor, name) {
		a.Nvidia = nvidiaVersion(driver)
	}
	return a
}
