// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"path/filepath"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// TestFiringScaleOverridesFromGame pins the BR family's firing effect 54e44bf4: its root names
// 8a55b5c9 (scale A) and a7442a48 (scale B), and the BR75 (2b1824d5, 1 magnification level) and the
// MA40 (48c19d2d, none) both export a7442a48 from zoom_level (infinite-library
// docs/research/firing-effect-scales.md).
func TestFiringScaleOverridesFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = a.Close() })
	r, done, err := openShotReader(t.Context(), a, root, module, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer done()
	tab := &ShotTable{
		Effects: map[string]ShotEffect{"54e44bf4": {Effect: "54e44bf4"}},
		Weapons: map[string]WeaponShot{"2b1824d5": {Firing: "54e44bf4"}, "48c19d2d": {Firing: "54e44bf4"}},
	}
	r.scaleOverrides(t.Context(), tab)
	fx := tab.Effects["54e44bf4"]
	if fx.ScaleAOverride != "#8a55b5c9" || fx.ScaleBOverride != "#a7442a48" {
		t.Fatalf("overrides A %q B %q", fx.ScaleAOverride, fx.ScaleBOverride)
	}
	for key, levels := range map[string]int{"2b1824d5": 1, "48c19d2d": 0} {
		w := tab.Weapons[key]
		if w.ZoomLevels != levels {
			t.Errorf("%s zoom levels %d, want %d", key, w.ZoomLevels, levels)
		}
		found := false
		for _, f := range w.Functions {
			if f.Export == "#a7442a48" && f.Import == "zoom_level" {
				found = true
			}
		}
		if !found {
			t.Errorf("%s exports no #a7442a48 from zoom_level: %+v", key, w.Functions)
		}
	}
}
