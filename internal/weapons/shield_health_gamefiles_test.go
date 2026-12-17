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

	"github.com/JGtm/halo-infinite-map-images/himap"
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
	if g.AlphaBlendMode != 1 {
		t.Errorf("health alpha blend %d, want 1", g.AlphaBlendMode)
	}
	b, _ := json.Marshal(h.Functions)
	t.Logf("functions %s", b)

	// The always-on fill: attachment 2, effe 661d5f3e, efge 29e3893e, scale A function 32 (no
	// import, default 1), blend 9, double sided, its own colors (modes 0).
	f := evs.Fill
	if f == nil || f.Effect != "661d5f3e" || len(f.Generators) != 1 || f.Generators[0].Generator != "29e3893e" {
		t.Fatalf("fill %+v", f)
	}
	var ff *IdleFunction
	for i := range f.Functions {
		if f.Functions[i].Export == f.ScaleA {
			ff = &f.Functions[i]
		}
	}
	if ff == nil || ff.Import != "" || ff.Default != 1 || ff.TurnOffWith != "" {
		t.Fatalf("fill scale A %q: %+v", f.ScaleA, ff)
	}
	fg := f.Generators[0]
	if fg.AlphaBlendMode != 9 || !fg.DoubleSided || fg.EdgeColorMode != 0 || fg.PlasmaCenterColorMode != 0 || fg.PlasmaEdgeColorMode != 0 {
		t.Errorf("fill generator blend %d doubleSided %t modes %d %d %d", fg.AlphaBlendMode, fg.DoubleSided, fg.EdgeColorMode, fg.PlasmaCenterColorMode, fg.PlasmaEdgeColorMode)
	}
	if fg.EdgeGlowIntensity.Curve == nil || curveAt(fg.EdgeGlowIntensity.Curve, 1) != 5 {
		t.Errorf("fill edge %+v", fg.EdgeGlowIntensity)
	}
	if fg.PlasmaTileScale != 3 || fg.Noise1.File != "fx-e3563688.png" || fg.Noise2.File != "fx-448968d4.png" {
		t.Errorf("fill generator tile %g noise %s %s", fg.PlasmaTileScale, fg.Noise1.File, fg.Noise2.File)
	}
}
