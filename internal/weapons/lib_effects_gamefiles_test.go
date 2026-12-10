//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package weapons

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// TestLibEffectMatchesHimap: where both readers read a system, the entry built from the Library's
// readers is himap's, field for field (the program family aside): the Plasma grenade's detonation
// 2ed0110d (4 systems himap reads of 7) and the Shock Rifle's idle effect 1e471031 (all 12).
func TestLibEffectMatchesHimap(t *testing.T) {
	root, err := resolveGameRoot("")
	if err != nil {
		t.Skip(err)
	}
	module, ok := installedModule(root, "ctf_breaker")
	if !ok {
		t.Skip("Breaker is not installed")
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gm.Close() }()
	w := effectWriter{a: a, dir: t.TempDir(), written: map[string]bool{}}
	for _, id := range []uint32{0x2ed0110d, 0x1e471031} {
		hfx, err := a.EffetDeParticules(id)
		if err != nil {
			t.Fatalf("%08x himap: %v", id, err)
		}
		lfx, err := gm.ParticleEffect(id)
		if err != nil {
			t.Fatalf("%08x library: %v", id, err)
		}
		// The Library's systems by (event, particle, rank among that pair).
		lib := map[string]library.ParticleSystem{}
		seen := map[string]int{}
		for _, s := range lfx.Systems {
			k := fmt.Sprintf("%d/%08x", s.Event, s.Particle)
			lib[fmt.Sprintf("%s/%d", k, seen[k])] = s
			seen[k]++
		}
		seen = map[string]int{}
		matched := 0
		for _, s := range hfx.Systems {
			k := fmt.Sprintf("%d/%08x", s.Event, s.Render.Particle)
			key := fmt.Sprintf("%s/%d", k, seen[k])
			seen[k]++
			ls, ok := lib[key]
			if !ok {
				t.Errorf("%08x: system %s read by himap, not by the Library", id, key)
				continue
			}
			want, err := w.system(s)
			if err != nil {
				t.Fatal(err)
			}
			// himap reads a system's first emitter; the Library writes one entry per emitter, the
			// first of which is the one to compare.
			all, ok, err := w.libSystems(t.Context(), gm, fmt.Sprintf("%08x", id), ls)
			if err != nil || !ok || len(all) == 0 {
				t.Fatalf("%08x: system %s: library entry %v %v", id, key, ok, err)
			}
			got := all[0]
			got.Render.Program = ""
			// The motion fields only the Library reads (emitterMotion).
			got.Emitter.EmitterFlags, got.Emitter.EndingInterpolant = 0, nil
			got.Emitter.AccelerationStart, got.Emitter.AccelerationEnd = nil, nil
			wb, _ := json.Marshal(want)
			gb, _ := json.Marshal(got)
			if string(wb) != string(gb) {
				t.Errorf("%08x: system %s differs\n himap   %s\n library %s", id, key, wb, gb)
				continue
			}
			matched++
		}
		t.Logf("%08x: %d of himap's %d systems match the Library's entry (the Library reads %d)", id, matched, len(hfx.Systems), len(lfx.Systems))
	}
	// The Frag's detonation heat (d6b89d52) carries its heat map's own frame count, 15 (the Library's
	// particle_look.go at 7e5acef; the view reads the heat map's layer by it).
	fx, ok, err := w.libEffect(t.Context(), gm, 0x5251a763, 0)
	if err != nil || !ok {
		t.Fatalf("5251a763: %v %v", ok, err)
	}
	heat := 0
	for _, s := range fx.Systems {
		if s.Render.Program != "heat" {
			continue
		}
		heat++
		if c := s.Render.Constants["heatMap_texture_frameCount"]; len(c) != 1 || c[0] != 15 {
			t.Errorf("5251a763 heat system %s: heatMap_texture_frameCount %v, want [15]", s.Particle, c)
		}
	}
	if heat == 0 {
		t.Error("5251a763: no heat system")
	}
}

// TestFragDetonationFlare: the Frag's detonation (5251a763) carries its lens flare (27605c86),
// with its event's timing and drawable reflections.
func TestFragDetonationFlare(t *testing.T) {
	root, err := resolveGameRoot("")
	if err != nil {
		t.Skip(err)
	}
	module, ok := installedModule(root, "ctf_breaker")
	if !ok {
		t.Skip("Breaker is not installed")
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	w := effectWriter{a: a, dir: t.TempDir(), written: map[string]bool{}}
	flares := shotFlares(t.Context(), w, 0x5251a763)
	b, _ := json.Marshal(flares)
	t.Logf("%s", b)
	if len(flares) != 1 || flares[0].Lens != "27605c86" || len(flares[0].Reflections) == 0 {
		t.Fatalf("flares %s", b)
	}
}

// TestLibMeshMatchesHimap: the Library's particle mesh writes the same fx-<id>.bin bytes as himap's
// (the Shock Rifle's three particle models).
// TestFragDetonationMono: the Frag's detonation streak f146d2f5 is a one-channel bitmap (its
// alpha is the channel, IdleTexture.Mono) and the starburst fc3c65ec is not.
func TestFragDetonationMono(t *testing.T) {
	root, err := resolveGameRoot("")
	if err != nil {
		t.Skip(err)
	}
	module, ok := installedModule(root, "ctf_breaker")
	if !ok {
		t.Skip("Breaker is not installed")
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	w := effectWriter{a: a, dir: t.TempDir(), written: map[string]bool{}}
	for id, want := range map[uint32]bool{0xf146d2f5: true, 0xfc3c65ec: false} {
		_, _, mono, err := w.texture(id)
		if err != nil {
			t.Fatalf("%08x: %v", id, err)
		}
		if mono != want {
			t.Errorf("%08x: mono %v, want %v", id, mono, want)
		}
	}
}

func TestLibMeshMatchesHimap(t *testing.T) {
	root, err := resolveGameRoot("")
	if err != nil {
		t.Skip(err)
	}
	module, ok := installedModule(root, "ctf_breaker")
	if !ok {
		t.Skip("Breaker is not installed")
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gm.Close() }()
	hd, ld := t.TempDir(), t.TempDir()
	hw := effectWriter{a: a, dir: hd, written: map[string]bool{}}
	lw := effectWriter{a: a, dir: ld, written: map[string]bool{}}
	for _, id := range []uint32{0x3c8e80bc, 0x1338bc59, 0x1ed87b61} {
		hf, err := hw.model(id)
		if err != nil {
			t.Fatal(err)
		}
		lf, err := lw.libModel(gm, id)
		if err != nil {
			t.Fatal(err)
		}
		hb, _ := os.ReadFile(filepath.Join(hd, hf))
		lb, _ := os.ReadFile(filepath.Join(ld, lf))
		if !bytes.Equal(hb, lb) {
			t.Errorf("%08x: himap %d bytes, library %d bytes, not equal", id, len(hb), len(lb))
		}
	}
}

// TestSwordIdlePlasmaFromLibrary: the Energy Sword (4ff3937e) attaches its plasma 1dc92177 and
// 308e2e2d, none of whose systems himap reads (shaders 1b9b5020, 226542e6); the idle reader takes
// them through the Library's (libIdleEffect), with the functions that turn them off with 1 - age.
func TestSwordIdlePlasmaFromLibrary(t *testing.T) {
	if !libIdleEffects {
		t.Skip("the Library's idle effects are held back (libIdleEffects)")
	}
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
	got, err := readIdleEffects(t.Context(), a, root, module, t.TempDir(), []string{"4ff3937e"})
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, e := range got["4ff3937e"] {
		seen[e.Effect] = true
		if len(e.Systems) == 0 {
			t.Errorf("%s: no system", e.Effect)
		}
		age := false
		for _, f := range e.Functions {
			age = age || f.Import == "age"
		}
		if !age {
			t.Errorf("%s: no function imports age (%+v)", e.Effect, e.Functions)
		}
	}
	for _, id := range []string{"1dc92177", "308e2e2d"} {
		if !seen[id] {
			t.Errorf("sword idle effect %s not read (%v)", id, seen)
		}
	}
}
