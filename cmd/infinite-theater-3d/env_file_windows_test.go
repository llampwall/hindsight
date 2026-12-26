// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadEnvFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "env.txt")
	if err := os.WriteFile(path, []byte("IT3D_BROWSER_ARGS=--js-flags=--a=1\r\nPATH=nothing\r\n\r\nIT3D_GPU_ADAPTER=3090\r\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	was := os.Getenv("PATH")
	t.Setenv(browserArgsEnv, "")
	t.Setenv("IT3D_GPU_ADAPTER", "5090")
	loadEnvFile(path)
	if got := os.Getenv(browserArgsEnv); got != "--js-flags=--a=1" {
		t.Errorf("%s = %q", browserArgsEnv, got)
	}
	if os.Getenv("PATH") != was || os.Getenv("IT3D_GPU_ADAPTER") != "5090" {
		t.Error("a name that is not ours, or one already set, was changed")
	}
	if got := webviewBrowserArgs("", gpuAdapterChoice{}, webviewShaderStoreKB); !strings.HasSuffix(got, " --js-flags=--a=1") {
		t.Errorf("browser arguments = %q", got)
	}
	loadEnvFile(filepath.Join(t.TempDir(), "none.txt"))
}
