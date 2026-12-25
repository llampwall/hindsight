// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"math"
	"os"
	"path/filepath"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// TestGrenadeSurfaceDetonationFromGame pins what a Frag detonating on a surface plays: its material
// effects (foot 0d6d28e0) slot 15 default-material entry, 62830502 then 61b3e97b; 61b3e97b is its
// airborne blast 5251a763's seven systems at the surface normal, plus the scorch, decal system
// 49b21946 (albedo d0f6b117, decal opaque 23, radius 0.6 to 0.8, fade time 25 s, random rotation).
func TestGrenadeSurfaceDetonationFromGame(t *testing.T) {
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
	dir := t.TempDir()
	tab, err := readShotEffects(t.Context(), a, root, module, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	for rank, g := range tab.Grenades {
		t.Logf("grenade %s projectile %s surface %v roles %v", rank, g.Projectile, g.Surface, g.Roles)
	}
	frag := tab.Grenades["0"]
	found := false
	for _, id := range frag.Surface {
		found = found || id == "61b3e97b"
	}
	if !found {
		t.Fatalf("frag surface detonation %v, 61b3e97b expected", frag.Surface)
	}
	// proj 580b8831 +0x958, the detonation's downward ray (exe 0x1408eed90).
	if frag.MaterialEffectRadius != 0.5 {
		t.Fatalf("frag material effect radius %g, 0.5 expected", frag.MaterialEffectRadius)
	}
	fx := tab.Effects["61b3e97b"]
	if len(fx.Systems) < 7 || len(fx.Decals) != 1 {
		t.Fatalf("61b3e97b: %d systems, decals %+v", len(fx.Systems), fx.Decals)
	}
	d := fx.Decals[0]
	if d.FadeTime != 25 || !d.RandomRotation || len(d.Decals) != 1 {
		t.Fatalf("scorch %+v", d)
	}
	e := d.Decals[0]
	if e.Albedo.File != "fx-d0f6b117.png" || e.Blend != 23 || e.Radius != [2]float32{0.6, 0.8} {
		t.Errorf("scorch decal %+v", e)
	}
	if _, err := os.Stat(filepath.Join(dir, e.Albedo.File)); err != nil {
		t.Error(err)
	}
	t.Logf("scorch start %v, clamp %v cull %v bias %v aspect %v, albedo %+v", d.Start, e.ClampAngle, e.CullAngle, e.DepthBias, e.Aspect, e.Albedo)
	// The Frag's scorch shader (49180225) has no tint.
	if e.Tint != nil || e.AlphaMultiplier != nil {
		t.Errorf("frag scorch tint %v alpha %v, none expected", e.Tint, e.AlphaMultiplier)
	}
}

// TestPlasmaDecalTintFromGame pins the Plasma's ground blast 77aca3ab's two decals: the scorch
// d29b120e (albedo d0f6b117, fade 30 s) and the splash 4a41cefe (albedo ee6084d8, fade 5 s), both
// of shader 9986ae8d with albedo_tint (0.00699541, 0.00699541, 0.02121901) and alpha_multiplier 1.
func TestPlasmaDecalTintFromGame(t *testing.T) {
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
	fx := tab.Effects["77aca3ab"]
	want := map[string]float32{"fx-d0f6b117.png": 30, "fx-ee6084d8.png": 5}
	if len(fx.Decals) != len(want) {
		t.Fatalf("77aca3ab decals %+v", fx.Decals)
	}
	for _, d := range fx.Decals {
		if len(d.Decals) != 1 {
			t.Fatalf("decal system %+v", d)
		}
		e := d.Decals[0]
		if fade, ok := want[e.Albedo.File]; !ok || d.FadeTime != fade {
			t.Errorf("decal %s fade %v", e.Albedo.File, d.FadeTime)
		}
		near := func(a, b float32) bool { return math.Abs(float64(a-b)) < 1e-7 }
		if len(e.Tint) != 3 || e.AlphaMultiplier == nil || *e.AlphaMultiplier != 1 ||
			!near(e.Tint[0], 0.00699541) || !near(e.Tint[1], 0.00699541) || !near(e.Tint[2], 0.02121901) {
			t.Errorf("decal %s tint %v alpha %v", e.Albedo.File, e.Tint, e.AlphaMultiplier)
		}
		t.Logf("decal %s fade %v tint %v alpha %v radius %v", e.Albedo.File, d.FadeTime, e.Tint, *e.AlphaMultiplier, e.Radius)
	}
}
