//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d): new file, the check kits of weapon_kits.go.

package himap

import (
	"path/filepath"
	"testing"
)

// TestWeaponKitsCheckKits reads the customization globals' kits and checks the kits whose region
// counts the Library CONFIRMED (docs/SOLVED.md "Weapon customization"), each keyed by (weapon,
// kit): the S7 and BR75 by their `weap`, the Bandit by its weap (its core is b2eb2abc). It logs whether the ranked Bandit
// Evo (`weap 6acdc44d`) has a record of its own.
func TestWeaponKitsCheckKits(t *testing.T) {
	racine, err := DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	levels, err := LevelsDir("pc")
	if err != nil {
		t.Skip(err)
	}
	a, err := OuvreArsenal(racine, filepath.Join(levels, "sgh_blueprint", "sgh_blueprint-rtx-new.module"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	recs, err := a.EnregistrementsArmes()
	if err != nil {
		t.Fatal(err)
	}
	kits, armes := 0, 0
	for _, e := range recs {
		n := 0
		for _, th := range e.Themes {
			n += len(th.Kits)
		}
		if n > 0 {
			armes++
		}
		kits += n
		cores := []uint32{}
		for _, th := range e.Themes {
			cores = append(cores, th.Noyau)
		}
		t.Logf("weap %08x cores %08x kits %d", e.Objet, cores, n)
	}
	if len(recs) != 24 || kits != 108 || armes != 14 {
		t.Errorf("%d records, %d kits on %d weapons; want 24, 108 on 14", len(recs), kits, armes)
	}
	cases := []struct {
		nom       string
		arme, kit uint32
		regions   int
	}{
		{"S7 The Surgeon", 0x0a1992bc, 0x8b762ab0, 14},
		{"S7 Skulltaker", 0x0a1992bc, 0x988a28d1, 11},
		{"BR75 BR75A2 Hammer", 0x2b1824d5, 0x18a893e1, 10},
		{"BR75 Corpsewrap", 0x2b1824d5, 0x988a28d1, 10},
		{"BR75 Devloop", 0x2b1824d5, 0xb8187429, 6},
		{"Bandit Inferno", 0x2fb21c87, 0x5e477cd6, 11},
	}
	for _, c := range cases {
		k, err := KitDeLArme(recs, c.arme, c.kit)
		if err != nil {
			t.Errorf("%s: %v", c.nom, err)
			continue
		}
		if len(k.Regions) != c.regions {
			t.Errorf("%s: %d regions, want %d", c.nom, len(k.Regions), c.regions)
		}
		t.Logf("%s: perm %08x regions %08x", c.nom, k.Permutation, k.Regions)
	}
	if _, err := KitDeLArme(recs, 0x0a1992bc, 0x18a893e1); err == nil {
		t.Errorf("S7 drew the BR75's Hammer kit")
	}
	for _, e := range recs {
		if e.Objet == 0x6acdc44d {
			t.Logf("Bandit Evo 6acdc44d has its own record: %d themes", len(e.Themes))
		}
	}
}
