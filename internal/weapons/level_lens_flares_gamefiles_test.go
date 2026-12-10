// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestRechargeLevelLensFlaresFromGame runs the sidecar writer (WriteLevelEffects) against the
// installed Recharge and counts its written lens flare placements and distinct lens tags: the
// Library's own reader (himap.LitLensFlaresScenario, lens_scenario.go) finds 91 placements on this
// map (08dd8860's commit message; lens_flocks_recharge_gamefiles_test.go pins the same count).
func TestRechargeLevelLensFlaresFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	placements, err := himap.LitEffetsScenario(module)
	if err != nil {
		t.Fatal(err)
	}
	index, err := WriteLevelEffects(context.Background(), root, module, t.TempDir(), placements)
	if err != nil {
		t.Fatal(err)
	}
	if len(index.LensPlacements) != 91 {
		t.Fatalf("lens placements: got %d, want 91", len(index.LensPlacements))
	}
	distinct := map[string]bool{}
	for _, p := range index.LensPlacements {
		distinct[p.Lens] = true
	}
	if len(index.LensFlares) != len(distinct) {
		t.Fatalf("LensFlares entries (%d) do not match the placements' distinct lens ids (%d)", len(index.LensFlares), len(distinct))
	}
	t.Logf("Recharge: %d lens flare placements, %d distinct lens tags", len(index.LensPlacements), len(distinct))
}
