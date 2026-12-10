// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestRechargeLevelEffectsFromGame(t *testing.T) {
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
	e, ok := index.Effects["52dcca45"]
	if !ok || len(e.Systems)+len(e.Generators) != 7 || len(e.Lights) == 0 {
		t.Fatalf("Dam effect: %+v", e)
	}
	// The camera distance curve (infinite-library camera-distance-curve.md): the pool's identity
	// 0 -> 1 over [0, 40]; the pit's spray 6d4e3b65 a constant 1 over an unset range.
	if c := e.CameraCurve; c == nil || c.Type != 0 || c.Min != 0 || c.Max != 1 || e.CameraRange != [2]float32{0, 40} {
		t.Fatalf("52dcca45 camera curve %+v range %v", c, e.CameraRange)
	}
	spray, ok := index.Effects["6d4e3b65"]
	if c := spray.CameraCurve; !ok || c == nil || c.Type != 1 || c.Min != 1 || c.Max != 1 || spray.CameraRange != [2]float32{} {
		t.Fatalf("6d4e3b65 camera curve %+v range %v (present %v)", c, spray.CameraRange, ok)
	}
	// The skylight rain 41fb083d: all three systems export now that 9d637765 (6a89ea98) is laid
	// out (infinite-library particle_look.go's Recharge lit family).
	rain, ok := index.Effects["41fb083d"]
	if !ok || len(rain.Systems) != 3 {
		t.Fatalf("41fb083d: %d systems (present %v)", len(rain.Systems), ok)
	}
	got := map[string]IdleSystem{}
	for _, s := range rain.Systems {
		got[s.Particle] = s
		t.Logf("41fb083d %s: program %s flags %#x priority %d mode %d access %d radius %v offset %v near %v far %v",
			s.Particle, s.Render.Program, s.Flags, s.Priority, s.GameMode, s.Accessibility, s.BoundRadius, s.CameraOffset, s.NearFade, s.FarFade)
	}
	if s, ok := got["6a89ea98"]; !ok || s.Render.Program != "lit" || s.Render.Shader != "9d637765" {
		t.Fatalf("6a89ea98: %+v", s.Render)
	}
}
