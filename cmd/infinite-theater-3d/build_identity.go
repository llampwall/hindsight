// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// build_identity.go — WHAT BUILD A MEASUREMENT RAN ON: the version, the commit it was built from,
// the executable's own hash and the IT3D_ variables the process started with (a test variable
// such as IT3D_LOD_CAP or IT3D_FAKE_NVIDIA_DRIVER changes what the app does). The server log's
// start line and every load report and freeze record carry it (system_info.go's `build`), so a
// soak or an audit can say which package and which switches it measured. A measurement that
// cannot say what it ran on is how one audit of Aquarius once measured Recharge.

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"runtime/debug"
	"sort"
	"strings"
	"sync"
)

// Commit is the commit the packaged build was made from. tools/package.ps1 sets it with
// -ldflags "-X main.Commit=<sha>[-dirty]"; a build without the flag falls back to Go's own VCS
// stamp (buildIdentity.CommitFrom says which).
var Commit = ""

// buildIdentity names the running build.
type buildIdentity struct {
	Version string `json:"version"`
	// Stamp: buildStamp (the version and the exe's write time), the key reports group by.
	Stamp  string `json:"stamp"`
	Commit string `json:"commit,omitempty"`
	// CommitFrom: "package" (tools/package.ps1's -X main.Commit) or "vcs" (Go's build stamp,
	// which names whatever repository the build ran in, and is only a fallback).
	CommitFrom string `json:"commitFrom,omitempty"`
	// Exe: the first 16 hex digits of the executable's SHA-256 ("" when it cannot be read).
	Exe string `json:"exe,omitempty"`
	// Env: every IT3D_ variable the process started with, "NAME=value", sorted. A value that
	// holds a path is replaced by "(path)": the record names hardware and switches, never paths.
	Env []string `json:"env"`
	// GPUAdapter: what --gpu-adapter or IT3D_GPU_ADAPTER resolved to (gpu_adapter.go): the
	// adapter's name, PCI id and LUID, or why it did not resolve; "" when neither was given.
	GPUAdapter string `json:"gpuAdapter,omitempty"`
}

// appBuildIdentity: read once.
var appBuildIdentity = sync.OnceValue(func() buildIdentity {
	b := buildIdentity{Version: Version, Stamp: buildStamp(), Env: it3dEnv(os.Environ()), GPUAdapter: appGPUAdapter().summary()}
	b.Commit, b.CommitFrom = commitOf(Commit, debug.ReadBuildInfo)
	if sum := exeSHA256(); len(sum) >= 16 {
		b.Exe = sum[:16]
	}
	return b
})

// exeSHA256 is the running executable's SHA-256 in hex ("" when it cannot be read). It names the
// build in records only: no cache is keyed by it (a cache is keyed by its inputs and its own
// builder's revision, so a new exe with unchanged inputs hits).
func exeSHA256() string {
	path, err := os.Executable()
	if err != nil {
		return ""
	}
	f, err := os.Open(path) //nolint:gosec // the running executable
	if err != nil {
		return ""
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))
}

// commitOf: the package's commit when set, else the VCS stamp's revision (with "-dirty" when the
// tree was modified).
func commitOf(pkg string, read func() (*debug.BuildInfo, bool)) (string, string) {
	if pkg = strings.TrimSpace(pkg); pkg != "" {
		return pkg, "package"
	}
	info, ok := read()
	if !ok || info == nil {
		return "", ""
	}
	rev, dirty := "", false
	for _, s := range info.Settings {
		switch s.Key {
		case "vcs.revision":
			rev = s.Value
		case "vcs.modified":
			dirty = s.Value == "true"
		}
	}
	if rev == "" {
		return "", ""
	}
	if dirty {
		rev += "-dirty"
	}
	return rev, "vcs"
}

// it3dEnv: the IT3D_ entries of env ("NAME=value"), sorted, path values replaced by "(path)".
func it3dEnv(env []string) []string {
	out := []string{}
	for _, kv := range env {
		name, value, ok := strings.Cut(kv, "=")
		if !ok || !strings.HasPrefix(strings.ToUpper(name), "IT3D_") {
			continue
		}
		if strings.ContainsAny(value, `\/`) || (len(value) >= 2 && value[1] == ':') {
			value = "(path)"
		}
		out = append(out, name+"="+value)
	}
	sort.Strings(out)
	return out
}

// logAttrs: the identity as the server log's start-line fields.
func (b buildIdentity) logAttrs() []any {
	return []any{"version", b.Version, "built", strings.TrimSpace(strings.TrimPrefix(b.Stamp, b.Version)),
		"commit", b.Commit, "commitFrom", b.CommitFrom, "exe", b.Exe, "env", strings.Join(b.Env, " "), "gpuAdapter", b.GPUAdapter}
}
