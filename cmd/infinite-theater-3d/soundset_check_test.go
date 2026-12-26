// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/footstepsounds"
	"github.com/llampwall/infinite-theater-3d/internal/reloadsounds"
)

// TestCheckSoundSetNamesTheMissingFile: two manifests of different shapes (names nested in arrays
// of objects; a name behind a path prefix), three files present and one listed file absent. The
// absent one is named under its own manifest, and a manifest that is not there is reported absent.
func TestCheckSoundSetNamesTheMissingFile(t *testing.T) {
	dir := t.TempDir()
	write := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, f := range []string{"reload_00000001.ogg", "reload_00000002.ogg", "announcer_doublekill_01.ogg"} {
		write(f, "x")
	}
	write(reloadsounds.ManifestName, `{"version": 13, "hits": {"2b1824d5": {
		"hit": [{"file": "reload_00000001.ogg", "delayMs": 0}],
		"shieldBreak": [{"file": "reload_00000002.ogg"}, {"file": "reload_1773138b.ogg", "delayMs": 160}]
	}}, "notes": ["not a sound"]}`)
	write(announcer.ManifestName, `{"version": 7, "lines": {"doublekill": {"takes": ["sounds/halo_infinite/announcer_doublekill_01.ogg"]}}}`)

	checks := checkSoundSet(dir)
	by := map[string]soundSetCheck{}
	for _, c := range checks {
		by[c.Manifest] = c
	}
	if c := by[reloadsounds.ManifestName]; c.Absent || c.Unreadable || c.Checked != 3 || !slices.Equal(c.Missing, []string{"reload_1773138b.ogg"}) {
		t.Errorf("reloads: %+v, want 3 checked and reload_1773138b.ogg missing", c)
	}
	if c := by[announcer.ManifestName]; c.Absent || c.Unreadable || c.Checked != 1 || len(c.Missing) != 0 {
		t.Errorf("announcer: %+v, want 1 checked and none missing", c)
	}
	if c := by[footstepsounds.ManifestName]; !c.Absent || c.Checked != 0 || len(c.Missing) != 0 {
		t.Errorf("footsteps: %+v, want absent", c)
	}
	if len(checks) != len(soundManifests) {
		t.Errorf("%d checks, want one per manifest (%d)", len(checks), len(soundManifests))
	}
}
