// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"path/filepath"
	"sort"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestShieldDepletedFromGame pins the depleted loop's read (shield_depleted.go): effe 5f5e948b, its
// 9 systems (infinite-library shield-break.md Addendum 2, "9 systems, 0 skipped"), `replace` on
// fx_root, the five unnamed locations exported as body markers on the Spartan's bones.
func TestShieldDepletedFromGame(t *testing.T) {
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
	d := tab.ShieldDepleted
	if d == nil || d.Effect != "5f5e948b" {
		t.Fatalf("depleted loop %+v, want effe 5f5e948b", d)
	}
	fx := tab.Effects[d.Effect]
	for _, s := range fx.Systems {
		t.Logf("system at %s -> %s: %+v", s.Location, d.Locations[s.Location], s)
	}
	t.Logf("lights %+v camera %v death %v", fx.Lights, fx.CameraRange, fx.DeathDelay)
	if len(fx.Systems) != 9 {
		t.Errorf("%d systems, want 9", len(fx.Systems))
	}
	// Every emitter's tint is the team color (infinite-library coverage-effe.md: tintOverrideMode 3
	// on all 9, 7 replacing the authored tint, 2 multiplying it).
	tinted := 0
	for i, s := range fx.Systems {
		if s.Emitter.TintOverrideMode != 3 {
			t.Errorf("system %d tint override %d, want 3 (team)", i, s.Emitter.TintOverrideMode)
		}
		if s.Emitter.EmitterFlags&0x10 != 0 {
			tinted++
		}
		t.Logf("system %d at %s: tint override %d/%d as tint %v, particle %s shader %s", i, s.Location, s.Emitter.TintOverrideMode, s.Emitter.Tint2OverrideMode, s.Emitter.EmitterFlags&0x10 != 0, s.Particle, s.Render.Shader)
	}
	if tinted != 2 {
		t.Errorf("%d systems multiply the team color, want 2", tinted)
	}
	if d.Locations["54b94882"] != "fx_root" || len(d.Locations) != 6 {
		t.Errorf("locations %v", d.Locations)
	}
	// The break (effe 85659616, shield-break.md §1.3): its prt3 systems, at fx_root (the event's
	// marker) or a body marker.
	b := tab.ShieldBreak
	if b == nil || b.Effect != "85659616" {
		t.Fatalf("break %+v, want effe 85659616", b)
	}
	bfx := tab.Effects[b.Effect]
	for i, s := range bfx.Systems {
		t.Logf("break system %d at %s -> %s: particle %s shader %s program %s blend %d tint override %d/%d as tint %v event %d duration %v flags %#x",
			i, s.Location, b.Locations[s.Location], s.Particle, s.Render.Shader, s.Render.Program, s.Render.BlendMode,
			s.Emitter.TintOverrideMode, s.Emitter.Tint2OverrideMode, s.Emitter.EmitterFlags&0x10 != 0, s.Event, s.EventDuration, s.Flags)
	}
	t.Logf("break lights %d generators %d death %v camera %v", len(bfx.Lights), len(bfx.Generators), bfx.DeathDelay, bfx.CameraRange)
	if len(bfx.Systems) != 4 {
		t.Errorf("break: %d systems, want 4", len(bfx.Systems))
	}
	markers, err := readBodyMarkers(t.Context(), root, module, shieldBodyMarkers(tab))
	if err != nil {
		t.Fatal(err)
	}
	var keys []string
	for k := range shieldBodyMarkers(tab) {
		keys = append(keys, k)
		if len(markers[k]) == 0 {
			t.Errorf("body marker %s not on the Spartan", k)
		}
		for _, m := range markers[k] {
			t.Logf("%s on %s at %v", k, m.Bone, m.Position)
		}
	}
	sort.Strings(keys)
	if len(keys) != 5 {
		t.Errorf("extra markers %v, want 5", keys)
	}
}
