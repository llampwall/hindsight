// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// TestLitGeneratorFromGame pins the Dynamo's blast chunks: its detonation e44e60c3 plays efge
// dd02e9b2, whose generator 0 is the lit particle template f45bd0ca (GeneratorEntry.Lit): 25 at
// once, up to 100, lifetime 1 s less up to 0.75, size 0.03 +- 0.02, base map 54631367 (64x64, four
// layers) written, its vector field and reflection map not.
func TestLitGeneratorFromGame(t *testing.T) {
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
	var lit *GeneratorEntry
	for _, fx := range tab.Effects {
		for i := range fx.Generators {
			if g := &fx.Generators[i]; g.Kind == library.GeneratorLitParticles {
				t.Logf("effect %s generator %s shader %s", fx.Effect, g.Name, g.Shader)
				lit = g
			}
		}
	}
	if lit == nil || lit.Lit == nil {
		t.Fatal("no lit particle generator in the shot table")
	}
	m := lit.Lit
	if m.Ints["initialCount"] != 25 || m.MaxInstances != 100 || m.Floats["particleLifetimeVar"][0] != 0.75 || m.Floats["sizeVar"][0] != 0.02 {
		t.Errorf("lit material ints %v maxInstances %d", m.Ints, m.MaxInstances)
	}
	if tr := m.Floats["basemap_texture_transform"]; len(tr) != 4 || tr[0] != 1 {
		t.Errorf("basemap transform %v", tr)
	}
	base := m.Textures["baseMap"]
	if base.Layers != 4 {
		t.Errorf("base map %+v", base)
	}
	if _, err := os.Stat(filepath.Join(dir, base.File)); err != nil {
		t.Error(err)
	}
	if m.Unwritten["vecFieldMap"] == "" || m.Unwritten["reflectionMap"] == "" {
		t.Errorf("unwritten %v", m.Unwritten)
	}
	// The Spike's lit trail (efge aaf4de3c generator 1, shader 544876ba): a trail at distance U, lit,
	// inputRoughness 0.8, constantSunShadow 1.
	var trail *GeneratorEntry
	for _, fx := range tab.Effects {
		for i := range fx.Generators {
			if g := &fx.Generators[i]; g.Kind == library.GeneratorTrail && g.Shader == "544876ba" {
				t.Logf("lit trail: effect %s generator %s textures %v", fx.Effect, g.Name, g.Trail.Textures)
				trail = g
			}
		}
	}
	if trail == nil || !trail.Trail.Lit || trail.Trail.UV != library.TrailUVDistance || trail.Trail.Floats["inputRoughness"][0] != 0.8 || trail.Trail.Floats["constantSunShadow"][0] != 1 {
		t.Fatalf("the Spike's lit trail: %+v", trail)
	}
	// The Frag and Spike blast carriers' child 187ef3ed (efge d0470cae, shader 8e501074): the wavy smoke
	// trail behind each blast streak, lit, at length U.
	var smoke *GeneratorEntry
	if fx, ok := tab.Effects["187ef3ed"]; ok {
		for i := range fx.Generators {
			if g := &fx.Generators[i]; g.Kind == library.GeneratorTrail && g.Shader == "8e501074" {
				t.Logf("blast smoke trail: generator %s floats %v ints %v textures %v", g.Name, g.Trail.Floats, g.Trail.Ints, g.Trail.Textures)
				for k, p := range g.Trail.Properties {
					b, _ := json.Marshal(p)
					t.Logf("blast smoke trail property %s: %s", k, b)
				}
				for k, p := range g.Trail.ColorProps {
					b, _ := json.Marshal(p)
					t.Logf("blast smoke trail color property %s: %s", k, b)
				}
				t.Logf("blast smoke trail colors %v functions %+v", g.Trail.Colors, g.Trail.Functions)
				t.Logf("blast smoke trail blend %d delay %v duration %v location %s", g.Blend, g.Delay, g.Duration, g.Location)
				for si, s := range fx.Systems {
					b, _ := json.Marshal(s.Render)
					t.Logf("187ef3ed system %d particle %s flags %#x render %s", si, s.Particle, s.Flags, b)
				}
				smoke = g
			}
		}
	}
	if smoke == nil || !smoke.Trail.Lit || smoke.Trail.UV != library.TrailUVLength {
		t.Fatalf("the blast carriers' smoke trail: %+v", smoke)
	}
}
