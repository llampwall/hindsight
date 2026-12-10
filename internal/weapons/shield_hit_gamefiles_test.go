// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// shield_hit_gamefiles_test.go — the Spartan shield's impact generator, read from the installed
// game into the library entry the view draws.

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestShieldHitFromGame(t *testing.T) {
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
	g, err := readShieldHit(context.Background(), a, root, module, dir)
	if err != nil || g == nil {
		t.Fatalf("shield hit: %+v, %v", g, err)
	}
	if g.Generator != "70e04608" || !g.Additive || g.HitColorMode != 3 || g.UseHitBlob {
		t.Errorf("generator %+v", g)
	}
	if g.HitIntensity.Input != "impactTime" || g.EdgeGlowIntensity.Constant == nil || *g.EdgeGlowIntensity.Constant != 0 {
		t.Errorf("properties: hit %+v, edge %+v", g.HitIntensity, g.EdgeGlowIntensity)
	}
	in, rad := g.HitIntensity.Curve, g.HitRadius.Curve
	if in == nil || rad == nil || g.InverseHitTime != 1 {
		t.Fatalf("curves: intensity %+v, radius %+v, inverse hit time %g", in, rad, g.InverseHitTime)
	}
	if got := curveAt(in, 0); got != 90 {
		t.Errorf("intensity at impact %g, want 90", got)
	}
	if got := curveAt(in, 1); got > 1e-3 {
		t.Errorf("intensity at 1 s %g, want 0", got)
	}
	if got := curveAt(rad, 0); got < 0.0999 || got > 0.1001 {
		t.Errorf("radius at impact %g, want 0.1", got)
	}
	if got := curveAt(rad, 1); got < 0.0499 || got > 0.0501 {
		t.Errorf("radius at 1 s %g, want 0.05", got)
	}
	if g.PlasmaTileScale != 2 || g.PlasmaScrollSpeed != 0.1 || g.EdgeInnerFadeRadius != 0.75 {
		t.Errorf("parameters %+v", g)
	}
	if g.Noise1.File != "fx-83a84c7e.png" || !g.Noise1.SRGB || g.Noise2.File != "fx-00003b45.png" || g.HitBlob.File != "fx-00002520.png" {
		t.Errorf("textures %+v %+v %+v", g.Noise1, g.Noise2, g.HitBlob)
	}
	for _, tx := range []GeneratorTexture{g.Noise1, g.Noise2, g.HitBlob} {
		if _, err := os.Stat(filepath.Join(dir, tx.File)); err != nil {
			t.Errorf("%s: %v", tx.File, err)
		}
	}

	// The shield's events (the Library's trigger table, docs/SOLVED.md "Shield overlay"): each
	// event's effect, marker, shield generator and event duration.
	evs, err := readShieldEvents(context.Background(), a, root, module, dir)
	if err != nil || evs == nil {
		t.Fatalf("shield events: %+v, %v", evs, err)
	}
	if evs.RechargeTime != 2 || evs.StunTime != 4 || evs.StunDuration != 5 {
		t.Errorf("shield section: recharge %g, stun %g / %g; want 2, 4 / 5", evs.RechargeTime, evs.StunTime, evs.StunDuration)
	}
	for name, w := range map[string]struct {
		effect, gen, marker string
		duration            float32
	}{
		"break":      {"85659616", "a00a8394", "fx_root", 0.75},
		"recharge":   {"a897ba6a", "35694cf3", "", 1.5},
		"despawn":    {"12ee4054", "673edb15", "", 3},
		"overshield": {"83b65e01", "5567ff61", "", 1},
	} {
		e := evs.Events[name]
		if e == nil || len(e.Generators) == 0 {
			t.Errorf("event %s: %+v", name, e)
			continue
		}
		if d := e.Duration[1] - w.duration; e.Effect != w.effect || e.Generators[0].Generator != w.gen || e.Marker != w.marker || d > 1e-3 || d < -1e-3 {
			t.Errorf("event %s: effect %s generator %s marker %q duration %v, want %+v", name, e.Effect, e.Generators[0].Generator, e.Marker, e.Duration, w)
		}
	}
	// The break's sparks (efge 309c8665 on shdv 40495cc7, event 2; infinite-library
	// shield-break.md): a team-colored, additive burst of 50 with air resistance 8, from inside its
	// sphere.
	var sparks *GeneratorEntry
	for i, g := range evs.Events["break"].Particles {
		t.Logf("break particle generator %d: shader %s event %d kind %s blend %d", i, g.Shader, g.Event, g.Kind, g.Blend)
		if g.Shader == "40495cc7" {
			sparks = &evs.Events["break"].Particles[i]
		}
	}
	if sparks == nil || sparks.Particles == nil {
		t.Fatalf("break sparks (shdv 40495cc7) not read: %+v", evs.Events["break"].Particles)
	}
	pg := sparks.Particles.ParticleGenerator
	t.Logf("sparks ints %v", pg.Ints)
	if sparks.Event != 2 || pg.Ints["particleColorOverrideMode"] != 3 || pg.Ints["initialParticleCount"] != 50 || pg.Ints["emitInsideShape"] != 1 {
		t.Errorf("sparks: event %d, ints %v", sparks.Event, pg.Ints)
	}
	if v := pg.Floats["airResistance"]; len(v) == 0 || v[0] != 8 {
		t.Errorf("sparks air resistance %v, want 8", v)
	}
	if d := evs.Events["depleted"]; d == nil || d.Effect != "5f5e948b" || d.Marker != "fx_root" {
		t.Errorf("depleted event %+v, want effe 5f5e948b at fx_root", d)
	}

	// The recharge (efge 35694cf3): the team color on every term, tinting its own grey colors (of
	// effectScaleB), its curves of the system's age.
	rc := evs.Events["recharge"].Generators[0]
	if !rc.Additive || !rc.TintInsteadOfReplace || rc.EdgeColorMode != 3 || rc.PlasmaCenterColorMode != 3 || rc.PlasmaEdgeColorMode != 3 || rc.HitColorMode != 3 {
		t.Errorf("recharge generator %+v", rc)
	}
	for name, p := range map[string]GeneratorProperty{"hitIntensity": rc.HitIntensity, "hitRadius": rc.HitRadius, "edgeGlowIntensity": rc.EdgeGlowIntensity} {
		if p.Input != "systemAge" || p.Curve == nil {
			t.Errorf("recharge %s %+v", name, p)
		}
	}

	// The despawn sweep (efge 673edb15, first read as the recharge): its own golden colors, every
	// curve of the system's age (the Library's bytes, docs/SOLVED.md "Shield overlay").
	r := evs.Events["despawn"].Generators[0]
	if !r.Additive || !r.UseHitBlob || r.HitBlob.File != "fx-a93df3b6.png" {
		t.Errorf("despawn generator %+v", r)
	}
	if r.EdgeColorMode != 0 || r.PlasmaCenterColorMode != 0 || r.PlasmaEdgeColorMode != 0 || r.HitColorMode != 0 {
		t.Errorf("despawn color modes %d %d %d %d", r.EdgeColorMode, r.PlasmaCenterColorMode, r.PlasmaEdgeColorMode, r.HitColorMode)
	}
	want := map[string][3]float32{"edge": {0.896, 0.947, 0.138}, "plasma": {0.939, 0.776, 0.188}, "plasmaEdge": {0.930, 0.831, 0.141}, "impact": {0.956, 0.723, 0.188}}
	for name, col := range map[string]ShieldColor{"edge": r.EdgeGlowColor, "plasma": r.PlasmaColor, "plasmaEdge": r.PlasmaEdgeColor, "impact": r.ImpactColor} {
		if col.Constant == nil || col.From >= len(r.Colors) {
			t.Errorf("despawn %s color %+v (table %v)", name, col, r.Colors)
			continue
		}
		for k, v := range r.Colors[col.From] {
			if d := v - want[name][k]; d > 0.01 || d < -0.01 {
				t.Errorf("despawn %s color %v, want %v", name, r.Colors[col.From], want[name])
				break
			}
		}
	}
	for name, p := range map[string]GeneratorProperty{"hitIntensity": r.HitIntensity, "hitRadius": r.HitRadius, "plasmaEdgeIntensity": r.PlasmaEdgeIntensity} {
		if p.Input != "systemAge" || p.Curve == nil {
			t.Errorf("despawn %s %+v", name, p)
		}
	}
	if r.HitIntensity.Curve != nil {
		if got := curveAt(r.HitIntensity.Curve, 0.105); got < 45 || got > 55 {
			t.Errorf("despawn hit intensity at 0.105 %g, want about 50", got)
		}
	}
}
