// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestEquipmentActivateFromGame pins equipment_activate.go on the installed game: Active Camo plays
// b6c254ee at 837cc441 (a body marker on b_l_hand), the Repulsor 79e2aacd with d50de22b and 01f64024
// on its gadget model and 4223c819 on the first-person arms, and a pushed player shows 3c38cb9c (the
// knockback block's biped effect, +0x27c / +0x110).
func TestEquipmentActivateFromGame(t *testing.T) {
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
	for family, e := range tab.EquipmentActivate {
		t.Logf("%s: %s locations %v gadget %v", family, e.Effect, e.Locations, e.GadgetMarkers)
	}
	camo := tab.EquipmentActivate["powerup_camo"]
	if camo == nil || camo.Effect != "b6c254ee" || camo.Locations["837cc441"] != "837cc441" {
		t.Errorf("camo activate %+v", camo)
	}
	// The activate effects' lens flares (activateFlares): the camo's 9e681ef4, the Overshield's
	// de41bca7, dc653bba and da05e795, each with its location, view, start and duration.
	lenses := func(e *ShieldBodyEffect) map[string]bool {
		out := map[string]bool{}
		if e == nil {
			return out
		}
		for _, f := range e.Flares {
			out[f.Lens] = true
			t.Logf("%s flare %s at %q camera %d start %.3f duration %.3f occlusion %+v reflections %d", e.Effect, f.Lens, f.Location, f.CameraMode, f.Start, f.Duration, f.Occlusion, len(f.Reflections))
		}
		return out
	}
	if got := lenses(camo); !got["9e681ef4"] {
		t.Errorf("camo activate flares %v", got)
	}
	if got := lenses(tab.EquipmentActivate["powerup_overshield"]); !got["de41bca7"] || !got["dc653bba"] || !got["da05e795"] {
		t.Errorf("overshield activate flares %v", got)
	}
	for family, e := range tab.EquipmentActivate {
		if len(e.Flares) > 0 && family != "powerup_camo" && family != "powerup_overshield" {
			lenses(e)
		}
	}
	rep := tab.EquipmentActivate[familyRepulsor]
	if rep == nil || rep.Effect != "79e2aacd" || len(rep.GadgetMarkers["d50de22b"]) != 2 || len(rep.GadgetMarkers["01f64024"]) != 1 {
		t.Errorf("repulsor activate %+v", rep)
	}
	if tab.KnockbackBiped == nil || tab.KnockbackBiped.Effect != "3c38cb9c" {
		t.Errorf("knockback biped %+v", tab.KnockbackBiped)
	}
	if th := tab.ThrusterEvade; th == nil || th.Effect != "244caacd" {
		t.Errorf("thruster evade %+v", th)
	} else {
		fx := tab.Effects[th.Effect]
		kinds := []string{}
		for _, g := range fx.Generators {
			kinds = append(kinds, g.Kind+"@"+g.Location)
		}
		t.Logf("thruster 244caacd: systems %d generators %v locations %v", len(fx.Systems), kinds, th.Locations)
		if len(fx.Generators) == 0 || fx.Generators[0].Kind != "contrail" {
			t.Errorf("thruster evade has no contrail generator: %v", kinds)
		}
	}
	markers, err := readBodyMarkers(t.Context(), root, module, shieldBodyMarkers(tab))
	if err != nil {
		t.Fatal(err)
	}
	if back := markers["d1b1ddf0"]; len(back) == 0 || back[0].Bone != "b_spine3" {
		t.Errorf("d1b1ddf0 (thruster contrail) %d instances", len(back))
	}
	if hand := markers["837cc441"]; len(hand) != 1 || hand[0].Bone != "b_l_hand" {
		t.Errorf("837cc441 %+v", hand)
	}
	if arms := markers["4223c819"]; len(arms) != 1 || arms[0].Bone == "" {
		t.Errorf("4223c819 (first-person arms) %+v", arms)
	} else {
		t.Logf("4223c819 on %q", arms[0].Bone)
	}
}
