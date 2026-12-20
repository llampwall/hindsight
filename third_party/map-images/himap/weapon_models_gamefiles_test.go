//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d): new file, the check weapon models of weapon_models.go.

package himap

import (
	"context"
	"path/filepath"
	"testing"
)

// TestWeaponModelsCheck reads the customization globals' weapon models and checks the ones whose region
// counts the Library CONFIRMED (docs/SOLVED.md "Weapon customization"), each keyed by (weapon,
// weapon model): the S7 and BR75 by their `weap`, the Bandit by its weap (its core is b2eb2abc). It logs whether the ranked Bandit
// Evo (`weap 6acdc44d`) has a record of its own.
func TestWeaponModelsCheck(t *testing.T) {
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
	modeles, armes := 0, 0
	for _, e := range recs {
		n := 0
		for _, th := range e.Themes {
			n += len(th.WeaponModels)
		}
		if n > 0 {
			armes++
		}
		modeles += n
		cores := []uint32{}
		for _, th := range e.Themes {
			cores = append(cores, th.Noyau)
		}
		t.Logf("weap %08x cores %08x weapon models %d", e.Objet, cores, n)
	}
	if len(recs) != 24 || modeles != 108 || armes != 14 {
		t.Errorf("%d records, %d weapon models on %d weapons; want 24, 108 on 14", len(recs), modeles, armes)
	}
	cases := []struct {
		nom          string
		arme, modele uint32
		regions      int
	}{
		{"S7 The Surgeon", 0x0a1992bc, 0x8b762ab0, 14},
		{"S7 Skulltaker", 0x0a1992bc, 0x988a28d1, 11},
		{"BR75 BR75A2 Hammer", 0x2b1824d5, 0x18a893e1, 10},
		{"BR75 Corpsewrap", 0x2b1824d5, 0x988a28d1, 10},
		{"BR75 Devloop", 0x2b1824d5, 0xb8187429, 6},
		{"Bandit Inferno", 0x2fb21c87, 0x5e477cd6, 11},
	}
	for _, c := range cases {
		k, err := WeaponModelDeLArme(recs, c.arme, c.modele)
		if err != nil {
			t.Errorf("%s: %v", c.nom, err)
			continue
		}
		if len(k.Regions) != c.regions {
			t.Errorf("%s: %d regions, want %d", c.nom, len(k.Regions), c.regions)
		}
		t.Logf("%s: perm %08x regions %08x", c.nom, k.Permutation, k.Regions)
	}
	if _, err := WeaponModelDeLArme(recs, 0x0a1992bc, 0x18a893e1); err == nil {
		t.Errorf("S7 drew the BR75's Hammer weapon model")
	}
	for _, e := range recs {
		if e.Objet == 0x6acdc44d {
			t.Logf("Bandit Evo 6acdc44d has its own record: %d themes", len(e.Themes))
		}
	}
}

// TestBanditEvoWearsM392WeaponModels checks every weapon model of the M392 Bandit's record (2fb21c87)
// against the Bandit Evo's own render model (6acdc44d): each region it lists must carry its
// permutation there (RegionsAbsentes), so ArmeWeaponModelDe draws it on the Evo's mesh.
func TestBanditEvoWearsM392WeaponModels(t *testing.T) {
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
	n := 0
	for _, e := range recs {
		if e.Objet != 0x2fb21c87 {
			continue
		}
		for _, th := range e.Themes {
			for _, w := range th.WeaponModels {
				n++
				missing, err := a.RegionsAbsentes(context.Background(), 0x6acdc44d, w)
				if err != nil {
					t.Fatal(err)
				}
				if len(missing) > 0 {
					t.Errorf("weapon model %08x (perm %08x): the Evo's render model lacks regions %08x of %08x", w.Nom, w.Permutation, missing, w.Regions)
				}
			}
		}
	}
	if n == 0 {
		t.Fatal("the M392 record lists no weapon model")
	}
	t.Logf("%d M392 weapon models checked on the Evo", n)
}

// TestFirstPersonWeaponModelRegions checks, for every weapon with a first-person block and every
// weapon model of its record (the Evo's from the M392's), whether the model its first-person rig
// draws carries each region the weapon model lists with its permutation; it logs the weapons whose
// first-person model is not the third-person one, and every missing region.
func TestFirstPersonWeaponModelRegions(t *testing.T) {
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
	weapons, _ := a.ArmesPremierePersonne()
	ctx := context.Background()
	checked, missingPairs := 0, 0
	for _, src := range weapons {
		enreg := src.Arme
		if enreg == 0x6acdc44d {
			enreg = 0x2fb21c87
		}
		for _, e := range recs {
			if e.Objet != enreg {
				continue
			}
			raw, _ := a.geo.Extract(src.Arme)
			if ref, _, ok := RefModeleVehicule(ctx, a.geo, raw); ok && ref != src.Mode {
				t.Logf("weap %08x: first-person mode %08x is not its third-person model %08x", src.Arme, src.Mode, ref)
			}
			for _, th := range e.Themes {
				for _, w := range th.WeaponModels {
					checked++
					missing, err := a.RegionsAbsentesPremierePersonne(ctx, src, w)
					if err != nil {
						t.Errorf("weap %08x weapon model %08x: %v", src.Arme, w.Nom, err)
						continue
					}
					if len(missing) > 0 {
						missingPairs++
						t.Logf("weap %08x weapon model %08x (perm %08x): first-person model %08x lacks regions %08x", src.Arme, w.Nom, w.Permutation, src.Mode, missing)
					}
				}
			}
		}
	}
	t.Logf("%d (weapon, weapon model) pairs checked in first person, %d lack a region", checked, missingPairs)
	if checked == 0 {
		t.Fatal("no first-person weapon with weapon models")
	}
}
