// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// charging_effects_gamefiles_test.go — the Plasma Pistol's charging effect, read from its trigger
// into the idle effect entry the view plays over a held charge.

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

const plasmaPistolKey = "c3542946"

// TestPlasmaPistolChargingEffectFromGame — trigger 0's charging effect 3515e05a (1.2 s) among the
// weapon's idle effects, marked charge, unscaled by any attachment function, its systems at
// 4232aaa1 in first (event 0) and third person (event 1), with its cheap lights.
func TestPlasmaPistolChargingEffectFromGame(t *testing.T) {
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
	got, err := readIdleEffects(context.Background(), a, root, module, t.TempDir(), []string{plasmaPistolKey})
	if err != nil {
		t.Fatal(err)
	}
	var charge *IdleEffect
	for i, e := range got[plasmaPistolKey] {
		t.Logf("effect %s charge=%v scales %q/%q systems %d lights %d", e.Effect, e.Charge, e.ScaleA, e.ScaleB, len(e.Systems), len(e.Lights))
		if e.Charge {
			if charge != nil {
				t.Fatalf("two charging effects")
			}
			charge = &got[plasmaPistolKey][i]
		}
	}
	if charge == nil {
		t.Fatal("no charging effect")
	}
	if charge.Effect != "3515e05a" || charge.ChargeTime < 1.19 || charge.ChargeTime > 1.21 || charge.ScaleA != "" {
		t.Fatalf("charging effect %s time %v scale A %q", charge.Effect, charge.ChargeTime, charge.ScaleA)
	}
	if len(charge.Markers["4232aaa1"]) == 0 {
		t.Errorf("no marker 4232aaa1 on the model: %v", charge.Markers)
	}
	fp, tp := 0, 0
	for _, s := range charge.Systems {
		if s.Location != "4232aaa1" || s.EventStart != 0 {
			t.Errorf("system %s at %s starts %v", s.Particle, s.Location, s.EventStart)
		}
		switch s.CameraMode {
		case 1:
			fp++
		case 2:
			tp++
		}
	}
	if fp == 0 || tp == 0 {
		t.Errorf("systems: %d first person, %d third person", fp, tp)
	}
	// All 7 systems: himap reads the 3 on bb632a18 and d0a86154; the 4 on c1cb53db (shader
	// b265be7d) and 40681e64 (eba5df59) come from the Library's read (addLibLeftOut).
	programs := map[string]string{}
	for _, s := range charge.Systems {
		t.Logf("system %s event %d camera %d shader %s program %q", s.Particle, s.Event, s.CameraMode, s.Render.Shader, s.Render.Program)
		programs[s.Particle] = s.Render.Program
	}
	if len(charge.Systems) != 7 {
		t.Errorf("%d systems, want 7", len(charge.Systems))
	}
	if programs["c1cb53db"] != "sprite" || programs["40681e64"] != "selfpalette" {
		t.Errorf("programs %v", programs)
	}
	if len(charge.Lights) == 0 {
		t.Errorf("no lights")
	}
	for _, l := range charge.Lights {
		t.Logf("light %s camera %d location %q", l.Light, l.Camera, l.Location)
	}
}

// TestRavagerChargedDetonationFromGame — the Ravager's charged barrel carries its own projectile's
// detonation: 58aee1fa blows up as 13afb919 on the ground and in the air, where the normal shot's
// e16e6169 plays a1041770, and the effect is in the table with the flames of its second event.
func TestRavagerChargedDetonationFromGame(t *testing.T) {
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
	got, err := readShotEffects(context.Background(), a, root, module, t.TempDir(), []string{"c30d87c7", plasmaPistolKey})
	if err != nil {
		t.Fatal(err)
	}
	w := got.Weapons["c30d87c7"]
	t.Logf("ravager roles %v surface %v; plasma pistol barrels %+v", w.Roles, w.Surface, got.Weapons[plasmaPistolKey].Barrels)
	if w.ChargedBarrel == nil || *w.ChargedBarrel != 1 || len(w.Barrels) != 1 {
		t.Fatalf("charged barrel %v of %d", w.ChargedBarrel, len(w.Barrels))
	}
	b := w.Barrels[0]
	if b.Projectile != "58aee1fa" || b.Roles["detonationAirborne"] != "13afb919" || b.Roles["detonationGround"] != "13afb919" {
		t.Errorf("charged barrel %+v", b)
	}
	if w.Roles["detonationAirborne"] != "a1041770" {
		t.Errorf("normal shot roles %v", w.Roles)
	}
	fx := got.Effects["13afb919"]
	flames := 0
	for _, s := range fx.Systems {
		t.Logf("system %s event %d start %v shape %d program %q", s.Particle, s.Event, s.EventStart, s.Emitter.Shape, s.Render.Program)
		if s.Event == 1 {
			flames++
		}
	}
	t.Logf("systems %d (event 1: %d) generators %d lights %d flares %d decals %d", len(fx.Systems), flames, len(fx.Generators), len(fx.Lights), len(fx.Flares), len(fx.Decals))
	if flames == 0 || len(fx.Decals) == 0 {
		t.Errorf("13afb919: %d systems in event 1, %d decals", flames, len(fx.Decals))
	}
}
