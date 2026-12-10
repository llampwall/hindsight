// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package mapmesh

import (
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/mapref"
)

// TestForgeInvisibleObjectsHidden: the "(Invisible)" force objects (Solitude's C lift is a Gravity
// Lift (Invisible) and a Kinetic Launcher (Invisible), drawn pink with arrows before this) are
// hidden although their category, Launchers / Lifts, is drawn; the visible launchers stay.
func TestForgeInvisibleObjectsHidden(t *testing.T) {
	data, err := mapref.DefaultForgeObjects()
	if err != nil {
		t.Fatal(err)
	}
	hidden, err := forgeHiddenForTest(t, data)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name string
		id   int32
		rep  int32
		want bool
	}{
		{"Gravity Lift (Invisible) 4x16", -1664834921, -1401729592, true},
		{"Kinetic Launcher (Invisible)", 1255932076, 1150891442, true},
		{"Kinetic Gravity Lift (Invisible)", 727617173, 1150891442, true},
		{"Gravity Bouncer 16x16 (Invisible)", -199122950, 0, true},
		// Solitude KOTH's C lift: an unnamed type placing Gravity Lift (Invisible)'s stand-in.
		{"352792487 (Gravity Lift (Invisible)'s representations) 4x16", 352792487, -1401729592, true},
		{"352792487 without a representation", 352792487, 0, true},
		{"Banished Gravity Lift MP (same model, its own variant)", -21358415, 0, false},
		{"Kinetic Launcher UNSC", 756568177, -568121384, false},
		{"Gravity Lift Banished", -1862679229, -111396194, false},
	} {
		var got bool
		if c.rep != 0 {
			got = hidden[himap.CleObjetVariante{TypeID: c.id, RepresentationID: c.rep}]
		} else {
			got = hidden[himap.CleObjetVariante{TypeID: c.id, SansRepresentation: true}]
		}
		if got != c.want {
			t.Errorf("%s: hidden = %v, want %v", c.name, got, c.want)
		}
	}
}

// forgeHiddenForTest resolves the embedded catalog with the embedded current-build category
// table, the pair a built variant layer gets.
func forgeHiddenForTest(t *testing.T, data []byte) (map[himap.CleObjetVariante]bool, error) {
	t.Helper()
	categories, err := mapref.DefaultForgeCategories()
	if err != nil {
		t.Fatal(err)
	}
	return ForgeHiddenObjects(data, categories)
}

// TestForgeHiddenCategoryCurrentIDs: the embedded catalog's category tree names an old build's
// ids, so its type-level rule never matched a placement (the Match Flow markers drew as floor
// pads). The current build's category table fixes that: 3bf9faf3 "Team Intro Arrow Front",
// listed by the game under Gameplay > Match Flow, is hidden, while adeee6d8 "Grenade
// Dispenser", under Gameplay > Equipment, is not.
func TestForgeHiddenCategoryCurrentIDs(t *testing.T) {
	data, err := mapref.DefaultForgeObjects()
	if err != nil {
		t.Fatal(err)
	}
	hidden, err := forgeHiddenForTest(t, data)
	if err != nil {
		t.Fatal(err)
	}
	// The ids are the foods' GlobalIDs, the decimal int32 form both the catalog's "objects"
	// map and the category table use for them: 3bf9faf3 = 1006238451, adeee6d8 = -1376852264.
	checks := []struct {
		name string
		id   int32
		want bool
	}{
		{"Team Intro Arrow Front (3bf9faf3)", 1006238451, true},
		{"Grenade Dispenser (adeee6d8)", -1376852264, false},
	}
	for _, c := range checks {
		if got := hidden[himap.CleObjetVariante{TypeID: c.id, SansRepresentation: true}]; got != c.want {
			t.Errorf("%s: hidden = %v, want %v", c.name, got, c.want)
		}
	}
}

func TestInvisibleName(t *testing.T) {
	for name, want := range map[string]bool{
		"Gravity Lift (Invisible)":                 true,
		"Invisible Forerunner Kinetic Launcher MP": true,
		"Kinetic Launcher UNSC":                    false,
		"Primitive Cylinder":                       false,
	} {
		if got := invisibleName(name); got != want {
			t.Errorf("invisibleName(%q) = %v, want %v", name, got, want)
		}
	}
}
