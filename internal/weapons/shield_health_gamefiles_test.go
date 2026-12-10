// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// shield_health_gamefiles_test.go — the Spartan biped's health attachment (shield_health.go), read
// from the installed game.

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestShieldHealthFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	if _, err := os.Stat(module); err != nil {
		t.Skip(err)
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	dir := t.TempDir()
	evs, err := readShieldEvents(context.Background(), a, root, module, dir)
	if err != nil || evs == nil || evs.Health == nil {
		t.Fatalf("shield events %+v, %v", evs, err)
	}
	h := evs.Health
	if h.Effect != "e38f201a" || len(h.Generators) != 1 || h.Generators[0].Generator != "89f05d91" {
		t.Fatalf("health %s generators %d", h.Effect, len(h.Generators))
	}
	var fa *IdleFunction
	for i := range h.Functions {
		if h.Functions[i].Export == h.ScaleA {
			fa = &h.Functions[i]
		}
	}
	if fa == nil || fa.Import != "shield_effects_vitality" || fa.TurnOffWith != "body_vitality" || fa.Mapping == nil || h.ScaleB != "fx_camo" {
		b, _ := json.Marshal(h.Functions)
		t.Fatalf("scale A %q (%+v), B %q; functions %s", h.ScaleA, fa, h.ScaleB, b)
	}
	// fx_camo (scale B) is 1 - active_camouflage: 1 on a player without camo.
	var fb *IdleFunction
	for i := range h.Functions {
		if h.Functions[i].Export == "fx_camo" {
			fb = &h.Functions[i]
		}
	}
	if fb == nil || fb.Import != "active_camouflage" || fb.Mapping == nil {
		t.Errorf("scale B %+v", fb)
	}
	g := h.Generators[0]
	edge := g.EdgeGlowIntensity
	if edge.Input != "effectScaleA" || edge.Combine != 2 || edge.CombineInput != "effectScaleA" || edge.Curve == nil {
		t.Fatalf("edge %+v", edge)
	}
	if got := curveAt(edge.Curve, 0); got != 250 {
		t.Errorf("edge at 0 %g, want 250", got)
	}
	if got := curveAt(edge.Curve, 1); got > 1e-3 {
		t.Errorf("edge at 1 %g, want 0", got)
	}
	if g.Noise1.File != "fx-9f2b23a7.png" || g.Noise2.File != "fx-ee0ffe85.png" || g.PlasmaTileScale != 5 || g.ExtrusionDistance.Curve == nil {
		t.Errorf("generator %+v", g)
	}
	b, _ := json.Marshal(h.Functions)
	t.Logf("functions %s", b)
}
