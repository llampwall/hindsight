// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/ambience"
)

// TestAmbienceKept — the manifest and a match's layout are read once and served from memory until
// their file changes: a manifest rewritten under the same size and time is not noticed (so it was not
// read again), one with another time is.
func TestAmbienceKept(t *testing.T) {
	data := t.TempDir()
	dir := soundsDir(data)
	file := filepath.Join(dir, ambience.ManifestName)
	write := func(take string) {
		writeSoundManifest(t, data, ambience.ManifestName, map[string]any{"version": ambience.ManifestVersion, "maps": map[string]any{
			"fo09_academy": map[string]any{"loop": "5d6cc1cb", "zones": 1, "beds": 1, "takes": []any{map[string]any{"file": take, "media": 1, "durationMs": 1000, "channels": 4}}},
		}})
	}
	var k ambienceKept
	bed := func() string {
		t.Helper()
		m, err := k.read(dir)
		if err != nil {
			t.Fatal(err)
		}
		lay, ok := k.layoutFor(m, "fo09_academy", filepath.Join(data, "map.mvar"), "abc")
		if !ok {
			t.Fatal("no layout")
		}
		return lay.Files[lay.Fallback]
	}
	if _, err := k.read(dir); err == nil {
		t.Fatal("a library that is not built has a manifest")
	}
	write("ambience_00000001.ogg")
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if got := bed(); got != "ambience_00000001.ogg" {
		t.Fatalf("first reading: %s", got)
	}

	// The same size and time: what is kept answers.
	write("ambience_00000002.ogg")
	if err := os.Chtimes(file, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if got := bed(); got != "ambience_00000001.ogg" {
		t.Fatalf("the manifest was read again: %s", got)
	}

	// A rebuilt library: both are made anew.
	later := info.ModTime().Add(2e9)
	if err := os.Chtimes(file, later, later); err != nil {
		t.Fatal(err)
	}
	if got := bed(); got != "ambience_00000002.ogg" {
		t.Fatalf("after a rebuild: %s", got)
	}

	// A variant that does not decode keeps the map's own bed, and a manifest that is gone is not kept.
	if err := os.WriteFile(filepath.Join(data, "map.mvar"), []byte("no variant"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := bed(); got != "ambience_00000002.ogg" {
		t.Fatalf("with an unreadable variant: %s", got)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if _, err := k.read(dir); err == nil {
		t.Fatal("a removed manifest is still served")
	}
}
