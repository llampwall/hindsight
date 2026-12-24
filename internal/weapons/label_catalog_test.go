// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// label_catalog_test.go — family mappings, including the local Bandit Evo split.

import (
	"fmt"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/refdata"
)

// levelUpRegistryFamilies is the family to key projection of LevelUp's
// weaponRegistryInfiniteFilmshell (apps/go-api/internal/games/weapons/registry.go, worktree
// replay-3d, branch integration): one line per family, first id per key, in the registry's
// order, with the Bandit Evo split locally and the second Heatwave and Bulldog tags added.
var levelUpRegistryFamilies = map[string]string{
	"2b1824d5": "hinf_br75",
	"2fb21c87": "hinf_bandit",
	"6acdc44d": "hinf_bandit_evo",
	"48c19d2d": "hinf_ma40_ar",
	"f5c335df": "hinf_ma5k_avenger",
	"fd98554c": "hinf_vk78_commando",
	"0a1992bc": "hinf_s7_sniper",
	"b619d84a": "hinf_cqs48_bulldog",
	"cc7fe33f": "hinf_cqs48_bulldog",
	"767db96d": "hinf_hydra",
	"71ab0a2c": "hinf_m41_spnkr",
	"9d6aaed2": "hinf_fuel_rod_spnkr",
	"f408190f": "hinf_sidekick",
	"c3542946": "hinf_plasma_pistol",
	"b533957e": "hinf_needler",
	"a0955e9e": "hinf_sentinel_beam",
	"4ff3937e": "hinf_energy_sword",
	"841ac5e5": "hinf_gravity_hammer",
	"0d20c469": "hinf_skewer",
	"230447b1": "hinf_cindershot",
	"2ac9c2ff": "hinf_heatwave",
	"5ac6cfb2": "hinf_heatwave",
	"c30d87c7": "hinf_ravager",
	"9387a8b9": "hinf_shock_rifle",
	"1a22fee6": "hinf_shock_rifle",
	"84bd29ed": "hinf_disruptor",
	"80977ba5": "hinf_mangler",
	"d7915565": "hinf_mutilator",
	"30484ea6": "hinf_pulse_carbine",
	"daf193c7": "hinf_stalker_rifle",
	"adb78225": "hinf_stalker_rifle",
	"3e070217": "hinf_vestige_carbine",
	"b6dbead8": "hinf_frag_grenade",
	"c1e1bab0": "hinf_plasma_grenade",
	"3ad55da4": "hinf_dynamo_grenade",
	"00007ca9": "hinf_unarmed",
	"e9e7ff79": "hinf_coil_kinetic",
	"1d63a8cd": "hinf_coil_kinetic",
}

// TestFamilyToKeyMatchesLevelUpRegistry checks the registry projection and the local Evo key.
func TestFamilyToKeyMatchesLevelUpRegistry(t *testing.T) {
	cat, err := LoadLabelCatalog()
	if err != nil {
		t.Fatal(err)
	}
	if got, want := cat.FamilyToKey["6acdc44d"], "hinf_bandit_evo"; got != want {
		t.Fatalf("6acdc44d: got %q want %q", got, want)
	}
	if got, want := len(cat.FamilyToKey), len(levelUpRegistryFamilies); got != want {
		t.Fatalf("entry count: got %d want %d", got, want)
	}
	for family, key := range levelUpRegistryFamilies {
		if got, ok := cat.FamilyToKey[family]; !ok || got != key {
			t.Fatalf("family %s: got %q want %q", family, got, key)
		}
	}
}

// TestModelKeysForWeaponName — a weapon named by its display name (as a GameCMS theme file
// carries it) resolves to every model key of the weapon that name names: the BR75 to its
// family, a two-family weapon (the Bandit, the Shock Rifle) to both, so the key the replay
// writes is always covered.
func TestModelKeysForWeaponName(t *testing.T) {
	cat, err := LoadLabelCatalog()
	if err != nil {
		t.Fatal(err)
	}
	cases := map[string][]string{
		"BR75 Battle Rifle":  {"2b1824d5"},
		"MA40 Assault Rifle": {"48c19d2d"},
		"M392 Bandit":        {"2fb21c87", "6acdc44d"},
		"Bandit Evo":         {"6acdc44d"},
		"Shock Rifle":        {"1a22fee6", "9387a8b9"},
		"Stalker Rifle":      {"adb78225", "daf193c7"},
		"Vestige Carbine":    {"3e070217"},
		"MK50 Sidekick":      {"f408190f"},
	}
	for name, want := range cases {
		got := cat.ModelKeysForWeaponName(name)
		if strings.Join(got, ",") != strings.Join(want, ",") {
			t.Errorf("%s: got %v, want %v", name, got, want)
		}
	}
	if got := cat.ModelKeysForWeaponName("NoSuchWeapon"); got != nil {
		t.Fatalf("NoSuchWeapon: got %v, want nil", got)
	}
}

// TestHeatwaveShotsAreASpread: the Heatwave's shots render as a fan of bolts (`spread`), not as
// the Sentinel Beam's continuous `light` ray, in both tables the documents are completed from.
func TestHeatwaveShotsAreASpread(t *testing.T) {
	c, err := LoadLabelCatalog()
	if err != nil {
		t.Fatal(err)
	}
	for _, family := range []string{"2ac9c2ff", "5ac6cfb2"} { // the base tag and the ranked one
		if got := c.LabelCatalog.Weapons[mustParseFamily(family)].Fx; got != "spread" {
			t.Errorf("weapon table: Heatwave %s fx = %q, want spread", family, got)
		}
		if got := refdata.Labels().Weapons[mustParseFamily(family)].Fx; got != "spread" {
			t.Errorf("replay labels: Heatwave %s fx = %q, want spread", family, got)
		}
	}
}

// TestFamilyTablesAgree: the two embedded family tables (refdata, for the build; tables/, for the
// served document) name the same weapons, so an id added to one alone does not lose its shots.
func TestFamilyTablesAgree(t *testing.T) {
	c, err := LoadLabelCatalog()
	if err != nil {
		t.Fatal(err)
	}
	build := refdata.WeaponKeys()
	if len(build) != len(c.FamilyToKey) {
		t.Errorf("refdata has %d families, tables/ %d", len(build), len(c.FamilyToKey))
	}
	for id, key := range build {
		if got := c.FamilyToKey[fmt.Sprintf("%08x", id)]; got != key {
			t.Errorf("family %08x: tables/ %q, refdata %q", id, got, key)
		}
	}
}
