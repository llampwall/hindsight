// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// variant.go — a build variant: a second packaged build of the app that runs beside the default
// one at the same time (tools\package.ps1 -Variant ...). The packaging sets these with
// `-ldflags -X main.<Name>=<value>`; an empty value keeps the default build exactly as it was.
//
// What a variant shares: the data folder, so its map, weapon, first-person, spartan-piece and
// variant-layer caches and the match store. Two copies building the same output take a
// cross-process lock per job key first (serve_jobs_lock.go), and the match store's lock is shared
// (internal/store/storelock.go); derived match documents are keyed by decoder revision
// (docrev.go). settings.json holds only the match store's folder, so it is shared too.
//
// What a variant keeps its own, and why each must differ for two copies to run together:
//   - server.lock / server.addr (server.lock-<id>): the lock admits one server per name
//     (serve_launch.go), and the address record sends a second double-click to its own build.
//   - logs (logs-<id>): the server log, load reports, freeze reports and setup steps.
//   - the WebView2 profile (webview2-<id>) and the saved window placement beside it.
//   - the default HTTP port and DevTools port, and the window title.
//   - the DevTools port variable is read as IT3D_DEVTOOLS_PORT_<ID> (variantEnv), so the one
//     user variable set for the default build does not open the same port in both.
import (
	"os"
	"strings"
)

var (
	// VariantID names the variant ("" for the default build): lowercase letters, digits and dashes.
	VariantID = ""
	// VariantTitle is the window's name ("" keeps appDisplayName).
	VariantTitle = ""
	// VariantPort is the default HTTP port ("" keeps 8177).
	VariantPort = ""
	// VariantDevToolsPort is the DevTools port the window opens when no variable names one
	// ("" opens none by default).
	VariantDevToolsPort = ""
)

// defaultHTTPPort is the default build's port.
const defaultHTTPPort = "8177"

// variantSuffix is "-<id>" for a variant, "" for the default build.
func variantSuffix() string {
	if id := strings.TrimSpace(VariantID); id != "" {
		return "-" + id
	}
	return ""
}

// variantEnvName is the environment variable name an override is read from: name itself for the
// default build, name_<ID> for a variant, so one user variable set for the default build does
// not steer the variant too.
func variantEnvName(name string) string {
	if id := strings.TrimSpace(VariantID); id != "" {
		return name + "_" + strings.ToUpper(strings.ReplaceAll(id, "-", "_"))
	}
	return name
}

// variantEnv reads an environment override under variantEnvName.
func variantEnv(name string) string {
	return os.Getenv(variantEnvName(name))
}

// appTitleName is the window's name: the variant's title, else appDisplayName.
func appTitleName() string {
	if t := strings.TrimSpace(VariantTitle); t != "" {
		return t
	}
	return appDisplayName
}

// defaultServeAddr is the default listen address: loopback on the variant's port or 8177.
func defaultServeAddr() string {
	port := strings.TrimSpace(VariantPort)
	if port == "" {
		port = defaultHTTPPort
	}
	return "127.0.0.1:" + port
}

// logsDirName is the data folder's logs folder for this build: logs, or logs-<id>.
func logsDirName() string { return "logs" + variantSuffix() }
