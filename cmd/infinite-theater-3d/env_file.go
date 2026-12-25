// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"log"
	"os"
	"path/filepath"
	"strings"
)

// envFilePath is a text file of NAME=value lines the app reads as its own environment, for a PC where it is started by
// something that passes none (a rig's service): %LOCALAPPDATA%\infinite-theater-3d\env.txt. No file, nothing changes.
func envFilePath() string {
	dir, err := os.UserCacheDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "infinite-theater-3d", "env.txt")
}

// browserArgsEnv adds arguments to the window's browser, for measuring (--js-flags=..., one of Chromium's switches).
const browserArgsEnv = "IT3D_BROWSER_ARGS"

// loadEnvFile sets the file's IT3D_ names the environment does not already have.
func loadEnvFile(path string) {
	b, err := os.ReadFile(path)
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(b), "\n") {
		name, value, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok || !strings.HasPrefix(name, "IT3D_") || os.Getenv(name) != "" {
			continue
		}
		_ = os.Setenv(name, value)
		log.Printf("env.txt: %s=%s", name, value)
	}
}
