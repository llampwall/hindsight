// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package reloadsounds

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestManifestStatus(t *testing.T) {
	dir := t.TempDir()
	if built, stale := ManifestStatus(dir); built || stale {
		t.Fatalf("no manifest: built %v stale %v", built, stale)
	}
	if err := writeManifest(dir, &Manifest{Version: ManifestVersion}); err != nil {
		t.Fatal(err)
	}
	if built, stale := ManifestStatus(dir); !built || stale {
		t.Fatalf("current manifest: built %v stale %v", built, stale)
	}
	if err := writeManifest(dir, &Manifest{Version: ManifestVersion - 1}); err != nil {
		t.Fatal(err)
	}
	if built, stale := ManifestStatus(dir); !built || !stale {
		t.Fatalf("older manifest: built %v stale %v", built, stale)
	}
	if err := os.WriteFile(filepath.Join(dir, ManifestName), []byte("{"), 0o644); err != nil {
		t.Fatal(err)
	}
	if built, _ := ManifestStatus(dir); built {
		t.Fatal("an unreadable manifest counts as built")
	}
}

func TestRemoveStaleTakesRemovesOnlyUnlistedTakes(t *testing.T) {
	dir := t.TempDir()
	kept, ventKept, stale := takeName(0x10), takeName(0x20), takeName(0x30)
	others := []string{"announcer.json", "announcer_doublekill_1.ogg", "reload_notes.txt", "hinf_br75.ogg"}
	for _, name := range append([]string{kept, ventKept, stale}, others...) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, takeName(0x40)), 0o755); err != nil {
		t.Fatal(err)
	}
	m := &Manifest{Version: ManifestVersion, Weapons: map[string]map[string]Reload{
		"2b1824d5": {"combat": {Sounds: []Sound{{Takes: []Take{{File: kept}}}}}},
	}, Vents: map[string]map[string]Vent{
		"daf193c7": {"combat": {Enter: VentClip{Sounds: []Sound{{Takes: []Take{{File: ventKept}}}}}}},
	}}
	removed, err := removeStaleTakes(dir, m)
	if err != nil || removed != 1 {
		t.Fatalf("removed %d (%v), want 1", removed, err)
	}
	if _, err := os.Stat(filepath.Join(dir, stale)); !os.IsNotExist(err) {
		t.Fatalf("the unlisted take is still there (%v)", err)
	}
	for _, name := range append([]string{kept, ventKept, takeName(0x40)}, others...) {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("%s was touched: %v", name, err)
		}
	}
}

func TestFramesToMs(t *testing.T) {
	for _, c := range []struct{ frames, fps, ms int }{{58, 30, 1933}, {130, 60, 2167}, {0, 30, 0}, {1, 30, 33}} {
		if got := framesToMs(c.frames, c.fps); got != c.ms {
			t.Errorf("framesToMs(%d, %d) = %d, want %d", c.frames, c.fps, got, c.ms)
		}
	}
}

// TestManifestWritesEmptySoundsAsList: a silent vent loop (and a missing phase) is written with
// `"sounds": []`, never null, which the viewer refuses.
func TestManifestWritesEmptySoundsAsList(t *testing.T) {
	dir := t.TempDir()
	m := &Manifest{Version: ManifestVersion,
		Weapons: map[string]map[string]Reload{"2ac9c2ff": {"combat": {Animation: "a", DurationMs: 400}}},
		Vents:   map[string]map[string]Vent{"daf193c7": {"combat": {Loop: VentClip{Animation: "combat:pistol:pp:vent_loop", DurationMs: 833}}}}}
	if err := writeManifest(dir, m); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, ManifestName))
	if err != nil {
		t.Fatal(err)
	}
	if s := string(raw); strings.Contains(s, "null") || strings.Count(s, `"sounds": []`) != 4 {
		t.Fatalf("manifest:\n%s", s)
	}
}

func TestRemoveStaleTakesKeepsStagedTakes(t *testing.T) {
	dir := t.TempDir()
	for _, f := range []string{"reload_00000001.ogg", "reload_00000002.ogg"} {
		if err := os.WriteFile(filepath.Join(dir, f), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	m := &Manifest{Version: ManifestVersion, Staged: map[string]Staged{"2ac9c2ff": {
		Enter: VentClip{Sounds: []Sound{{AtMs: 567, Takes: []Take{{File: "reload_00000001.ogg"}}}}},
	}}}
	removed, err := removeStaleTakes(dir, m)
	if err != nil {
		t.Fatal(err)
	}
	if removed != 1 {
		t.Errorf("removed %d takes, want 1", removed)
	}
	if _, err := os.Stat(filepath.Join(dir, "reload_00000001.ogg")); err != nil {
		t.Errorf("the staged take was removed: %v", err)
	}
}

// The first-person reload and swing takes (version 12) are kept by a rebuild.
func TestRemoveStaleTakesKeepsFirstPersonTakes(t *testing.T) {
	dir := t.TempDir()
	for _, f := range []string{"reload_00000001.ogg", "reload_00000002.ogg", "reload_00000003.ogg"} {
		if err := os.WriteFile(filepath.Join(dir, f), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	clip := func(file string) map[string]Reload {
		return map[string]Reload{"x": {Sounds: []Sound{{Takes: []Take{{File: file}}}}}}
	}
	m := &Manifest{Version: ManifestVersion,
		FirstPerson:      map[string]map[string]Reload{"2b1824d5": clip("reload_00000001.ogg")},
		MeleeFirstPerson: map[string]map[string]Reload{"4ff3937e": clip("reload_00000002.ogg")},
	}
	removed, err := removeStaleTakes(dir, m)
	if err != nil {
		t.Fatal(err)
	}
	if removed != 1 {
		t.Errorf("removed %d takes, want 1", removed)
	}
	for _, f := range []string{"reload_00000001.ogg", "reload_00000002.ogg"} {
		if _, err := os.Stat(filepath.Join(dir, f)); err != nil {
			t.Errorf("the first-person take %s was removed: %v", f, err)
		}
	}
}

// The hit and kill takes (hits.go) share the reload_ file names: a rebuild keeps them.
func TestRemoveStaleTakesKeepsHitTakes(t *testing.T) {
	dir := t.TempDir()
	for _, f := range []string{"reload_00000001.ogg", "reload_00000002.ogg", "reload_00000003.ogg"} {
		if err := os.WriteFile(filepath.Join(dir, f), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	m := &Manifest{Version: ManifestVersion, Hits: map[string]Hits{"2b1824d5": {
		Hit:  []HitTake{{Take: Take{File: "reload_00000001.ogg"}}},
		Kill: []HitTake{{Take: Take{File: "reload_00000002.ogg"}, DelayMs: 100}},
	}}}
	removed, err := removeStaleTakes(dir, m)
	if err != nil {
		t.Fatal(err)
	}
	if removed != 1 {
		t.Errorf("removed %d takes, want 1", removed)
	}
	for _, f := range []string{"reload_00000001.ogg", "reload_00000002.ogg"} {
		if _, err := os.Stat(filepath.Join(dir, f)); err != nil {
			t.Errorf("hit take %s was removed: %v", f, err)
		}
	}
}

// The friendly hit and shield break takes (version 5) are kept by a rebuild too: before version
// 13 they were deleted right after being written, and the viewer asked for files that were gone.
func TestRemoveStaleTakesKeepsFriendlyHitAndShieldBreakTakes(t *testing.T) {
	dir := t.TempDir()
	for _, f := range []string{"reload_00000001.ogg", "reload_00000002.ogg", "reload_00000003.ogg"} {
		if err := os.WriteFile(filepath.Join(dir, f), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	m := &Manifest{Version: ManifestVersion, Hits: map[string]Hits{"2b1824d5": {
		FriendlyHit: []HitTake{{Take: Take{File: "reload_00000001.ogg"}, DelayMs: 50}},
		ShieldBreak: []HitTake{{Take: Take{File: "reload_00000002.ogg"}, DelayMs: 160}},
	}}}
	removed, err := removeStaleTakes(dir, m)
	if err != nil {
		t.Fatal(err)
	}
	if removed != 1 {
		t.Errorf("removed %d takes, want 1", removed)
	}
	for _, f := range []string{"reload_00000001.ogg", "reload_00000002.ogg"} {
		if _, err := os.Stat(filepath.Join(dir, f)); err != nil {
			t.Errorf("take %s was removed: %v", f, err)
		}
	}
}

func TestRemoveStaleTakesKeepsZoomTakes(t *testing.T) {
	dir := t.TempDir()
	for _, f := range []string{"reload_00000001.ogg", "reload_00000002.ogg", "reload_00000003.ogg", "reload_00000004.ogg"} {
		if err := os.WriteFile(filepath.Join(dir, f), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	m := &Manifest{Version: ManifestVersion, Zoom: map[string]Zoom{"0a1992bc": {Levels: []ZoomLevel{
		{In: []HitTake{{Take: Take{File: "reload_00000001.ogg"}}}, Out: []HitTake{{Take: Take{File: "reload_00000003.ogg"}}}},
		{In: []HitTake{{Take: Take{File: "reload_00000002.ogg"}}}, Out: []HitTake{{Take: Take{File: "reload_00000003.ogg"}}}},
	}}}}
	removed, err := removeStaleTakes(dir, m)
	if err != nil {
		t.Fatal(err)
	}
	if removed != 1 {
		t.Errorf("removed %d takes, want 1", removed)
	}
	for _, f := range []string{"reload_00000001.ogg", "reload_00000002.ogg", "reload_00000003.ogg"} {
		if _, err := os.Stat(filepath.Join(dir, f)); err != nil {
			t.Errorf("zoom take %s was removed: %v", f, err)
		}
	}
}
