//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package weapons

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestShotGeneratorsFromGame: weapon 9ee81b6e's firing effect 8dff1639 has no system himap reads
// and two particle generators, kept as a generator-only effect; its default impact 24279432 (the
// bullet impact 27 weapons share) carries one next to its system; the Frag's airborne detonation
// 5251a763 three. Each generator has its base map written, and the weapon its primary trigger
// marker (where the view runs a firing effect's generators without a system).
func TestShotGeneratorsFromGame(t *testing.T) {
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
	got, err := readShotEffects(context.Background(), a, root, module, dir, []string{"9ee81b6e"})
	if err != nil {
		t.Fatal(err)
	}
	w, ok := got.Weapons["9ee81b6e"]
	if !ok || w.Firing != "8dff1639" || w.Roles["impact.default"] != "24279432" {
		t.Fatalf("weapon 9ee81b6e: %+v", w)
	}
	// Its firing effect has no system: its generators run at the primary trigger, written for it.
	if len(w.Markers["ee18be86"]) == 0 {
		t.Errorf("weapon 9ee81b6e: no primary_trigger marker written (%v)", w.Markers)
	}
	for _, c := range []struct {
		effect          string
		systems, others int
	}{{"8dff1639", 0, 2}, {"24279432", 1, 1}, {"5251a763", -1, 3}} {
		e, ok := got.Effects[c.effect]
		if !ok {
			t.Errorf("%s not written", c.effect)
			continue
		}
		if c.systems >= 0 && len(e.Systems) != c.systems {
			t.Errorf("%s: %d systems, want %d", c.effect, len(e.Systems), c.systems)
		}
		if len(e.Generators) != c.others {
			t.Errorf("%s: %d generators, want %d", c.effect, len(e.Generators), c.others)
		}
		for _, g := range e.Generators {
			base, ok := g.Particles.Textures["baseMap"]
			if g.Kind != "particles" || !ok {
				t.Errorf("%s generator %s: kind %q, base %v", c.effect, g.Name, g.Kind, ok)
				continue
			}
			if _, err := os.Stat(filepath.Join(dir, base.File)); err != nil {
				t.Errorf("%s generator %s: %v", c.effect, g.Name, err)
			}
			if g.Particles.Ints["max_count"] <= 0 {
				t.Errorf("%s generator %s: max_count %d", c.effect, g.Name, g.Particles.Ints["max_count"])
			}
		}
	}
}
