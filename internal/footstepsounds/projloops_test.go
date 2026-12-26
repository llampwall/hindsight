// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package footstepsounds

import (
	"os"
	"path/filepath"
	"testing"
)

// TestRemoveStaleTakesKeepsProjectileLoops: a flight loop's takes are listed, so a rebuild keeps them.
func TestRemoveStaleTakesKeepsProjectileLoops(t *testing.T) {
	dir := t.TempDir()
	m := &Manifest{Version: ManifestVersion, ProjectileLoops: map[string][]ProjectileLoop{
		"hinf_rocket":     {{Lsnd: "73d08a7c", Sound: Footstep{Takes: []Take{{File: "foot_00000011.ogg"}}}}},
		GrenadeLoopKey(1): {{Lsnd: "f6b7cc8d", Sound: Footstep{Takes: []Take{{File: "foot_00000012.ogg"}}}}},
	}}
	for _, name := range []string{"foot_00000011.ogg", "foot_00000012.ogg", "foot_00000013.ogg"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	removed, err := removeStaleTakes(dir, m)
	if err != nil {
		t.Fatal(err)
	}
	if removed != 1 {
		t.Fatalf("removed %d, want 1", removed)
	}
	for _, name := range []string{"foot_00000011.ogg", "foot_00000012.ogg"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Errorf("%s is gone", name)
		}
	}
}

// TestGrenadeLoopKey: the key the page builds from a throw's rank.
func TestGrenadeLoopKey(t *testing.T) {
	if got := GrenadeLoopKey(1); got != "grenade_1" {
		t.Fatalf("GrenadeLoopKey(1) = %q", got)
	}
}
