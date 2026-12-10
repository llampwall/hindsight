// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestPadItemEffectsFromGame pins the Threat Sensor's (eqip 72b63d69) pad effect: its attachment
// effe 7e955dc0 at fx_root (c510bc96), whose root names ground_pickup (5810c712) as its scale A
// override, with three systems: the brackets (prt3 862eb21c, billboard 5), the line (prt3
// dd5be119, billboard 4) and the icon (prt3 47051084, billboard 0). infinite-library
// docs/research/equipment-pad-line.md R2.2, R2.3.
func TestPadItemEffectsFromGame(t *testing.T) {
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
	tab := &ShotTable{Effects: map[string]ShotEffect{}}
	if err := readPadItems(t.Context(), a, root, module, t.TempDir(), []string{"72b63d69"}, tab); err != nil {
		t.Fatal(err)
	}
	item, ok := tab.PadItems["72b63d69"]
	if !ok {
		t.Fatalf("no pad item: %+v", tab.PadItems)
	}
	var line *PadItemEffect
	for i := range item.Effects {
		if item.Effects[i].Effect == "7e955dc0" {
			line = &item.Effects[i]
		}
	}
	if line == nil || line.Marker != "c510bc96" || line.ScaleAOverride != "#5810c712" {
		t.Fatalf("effects %+v", item.Effects)
	}
	if _, ok := item.Markers["c510bc96"]; !ok {
		t.Errorf("markers %+v", item.Markers)
	}
	fx := tab.Effects["7e955dc0"]
	want := map[string]int{"862eb21c": 5, "dd5be119": 4, "47051084": 0}
	got := map[string]int{}
	for _, s := range fx.Systems {
		got[s.Particle] = s.Emitter.Billboard
	}
	for p, b := range want {
		if g, ok := got[p]; !ok || g != b {
			t.Errorf("particle %s: billboard %d (present %v), want %d", p, g, ok, b)
		}
	}
	t.Logf("effects %+v; markers %+v; camera range %v; %d lights, %d generators", item.Effects, item.Markers, fx.CameraRange, len(fx.Lights), len(fx.Generators))
	for _, s := range fx.Systems {
		em := s.Emitter
		t.Logf("system %s loc %s coord %d billboard %d start %v end %v dir %v flags %d", s.Particle, s.Location, s.CoordinateSystem, em.Billboard, em.StartingInterpolant, em.EndingInterpolant, em.Direction, em.EmitterFlags)
	}
	for _, f := range item.Functions {
		t.Logf("function import %s export %s default %v invert %v mapping %+v", f.Import, f.Export, f.Default, f.Invert, f.Mapping)
	}
}

// TestPadItemPowerupGlowFromGame pins the power-up pickups' own blue glow: the Active Camo (eqip
// e7be9f5c) attaches lens ad46ef83 and gldf edd08e1f, the Overshield (b781197a) lens 9632da23 and
// gldf ba2753f1, each at marker b3f6c033 and scaled by 105e91da, the item's function invert(`on`
// f51b39c9) with default 0; the camo's light fades out with camera distance 30 to 60.
func TestPadItemPowerupGlowFromGame(t *testing.T) {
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
	tab := &ShotTable{Effects: map[string]ShotEffect{}}
	if err := readPadItems(t.Context(), a, root, module, t.TempDir(), []string{"e7be9f5c", "b781197a"}, tab); err != nil {
		t.Fatal(err)
	}
	for key, want := range map[string][2]string{"e7be9f5c": {"ad46ef83", "edd08e1f"}, "b781197a": {"9632da23", "ba2753f1"}} {
		item, ok := tab.PadItems[key]
		if !ok {
			t.Fatalf("%s: no pad item", key)
		}
		if len(item.Flares) != 1 || item.Flares[0].Lens != want[0] || item.Flares[0].Marker != "b3f6c033" || item.Flares[0].ScaleA != "#105e91da" {
			t.Errorf("%s flares %+v", key, item.Flares)
		}
		if len(item.Lights) != 1 || item.Lights[0].Light != want[1] || item.Lights[0].Marker != "b3f6c033" || item.Lights[0].ScaleA != "#105e91da" {
			t.Errorf("%s lights %+v", key, item.Lights)
		}
		if _, ok := item.Markers["b3f6c033"]; !ok {
			t.Errorf("%s markers %+v", key, item.Markers)
		}
		gate := false
		for _, f := range item.Functions {
			if f.Export == "#105e91da" && f.Import == "#f51b39c9" && f.Invert && f.Default == 0 {
				gate = true
			}
		}
		if !gate {
			t.Errorf("%s: no gate function 105e91da = invert(on): %+v", key, item.Functions)
		}
		for _, f := range item.Flares {
			t.Logf("%s flare %s falloff %v farFade %v occlusion %+v", key, f.Lens, f.Falloff, f.FarFade, f.Occlusion)
			for _, r := range f.Reflections {
				t.Logf("  reflection %s radius %v intensity %v color %v", r.Texture, r.Radius, r.Intensity, r.Color)
			}
		}
		for _, l := range item.Lights {
			t.Logf("%s light %s cameraFade %v color %+v intensity %+v radius %+v", key, l.Light, l.CameraFade, l.Color, l.Intensity.Function, l.Radius.Function)
		}
	}
	camo := tab.PadItems["e7be9f5c"]
	if len(camo.Flares) == 1 && len(camo.Flares[0].Reflections) != 5 {
		t.Errorf("camo flare: %d drawn reflections, want 5 (6, one \"do not render\")", len(camo.Flares[0].Reflections))
	}
	if len(camo.Lights) == 1 && camo.Lights[0].CameraFade != [2]float32{30, 60} {
		t.Errorf("camo light camera fade %v, want [30 60]", camo.Lights[0].CameraFade)
	}
}
