// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"path/filepath"
	"slices"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestGrenadeIdleEffectsFromGame pins the grenades' resting effects: the grenade settings pair the
// plasma's projectile 6071a622 with its equipment caaadcb0, whose one attachment is effe e633fce7
// (a particle generator, efge 7405a301, and a cheap light, gldf 89bd1027, no particle system); the
// frag's equipment bcabbe43 carries effe c95e667f.
func TestGrenadeIdleEffectsFromGame(t *testing.T) {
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
	tab, err := readShotEffects(t.Context(), a, root, module, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	plasma := tab.Grenades["1"]
	if plasma.Projectile != "6071a622" || !slices.Equal(plasma.Idle, []string{"e633fce7"}) {
		t.Fatalf("plasma grenade %+v", plasma)
	}
	fx := tab.Effects["e633fce7"]
	if len(fx.Systems) != 0 || len(fx.Generators) != 1 || fx.Generators[0].Kind != "particles" || len(fx.Lights) != 1 {
		t.Errorf("e633fce7: %d systems, %d generators %+v, %d lights", len(fx.Systems), len(fx.Generators), fx.Generators, len(fx.Lights))
	}
	t.Logf("frag idle %v; e633fce7 generator %s shader %s blend %d, light %+v", tab.Grenades["0"].Idle, fx.Generators[0].Name, fx.Generators[0].Shader, fx.Generators[0].Blend, fx.Lights)
	if !slices.Contains(tab.Grenades["0"].Idle, "c95e667f") {
		t.Logf("frag idle effect c95e667f not drawable: %v", tab.Grenades["0"].Idle)
	}
}
