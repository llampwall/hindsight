//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// TestFilmWeaponTable343ac86b reads the weapon tables of Live Fire match 343ac86b's stored film
// (the data folder named by IT3D_TEST_DATA) and checks that every weapon model and kill effect it
// names is real: the Library found 37 weapon models over 8 players. 11 of the 13 kill effects it
// names are customization globals kill effects (himap.Arsenal.EffetsDeMort); 66295a3c and 9a449882
// are not (libtool about: effe, referenced by 1 comp): the GameCMS catalog's 2024 OpTic and 2024 FaZe,
// which weapons.KillEffectClass adds.
func TestFilmWeaponTable343ac86b(t *testing.T) {
	data := os.Getenv("IT3D_TEST_DATA")
	if data == "" {
		t.Skip("IT3D_TEST_DATA not set")
	}
	root, err := store.New(data)
	if err != nil {
		t.Fatal(err)
	}
	looks := filmLooks(root, "343ac86b-2307-45c1-99b5-b8582162582f")
	if len(looks) == 0 {
		t.Skip("match 343ac86b's film is not stored")
	}
	racine, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	levels, err := himap.LevelsDir("pc")
	if err != nil {
		t.Skip(err)
	}
	a, err := himap.OuvreArsenal(racine, filepath.Join(levels, "sgh_blueprint", "sgh_blueprint-rtx-new.module"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	ids, err := a.EffetsDeMort()
	if err != nil {
		t.Fatal(err)
	}
	known := map[uint32]bool{}
	for _, id := range ids {
		known[id] = true
	}
	class := map[uint32]bool{}
	for _, id := range weapons.KillEffectClass(ids) {
		class[id] = true
	}
	models, effects, players, weapons := 0, 0, 0, map[uint32]bool{}
	distinct := map[uint32]bool{}
	outside := map[string]bool{}
	for _, l := range looks {
		has := false
		for _, w := range l.Weapons {
			if w.HasWeaponModel() {
				models++
			}
			if w.KillEffect == 0 || w.KillEffect == 0xffffffff {
				continue
			}
			effects++
			has = true
			weapons[w.Weap] = true
			distinct[w.KillEffect] = true
			if !known[w.KillEffect] {
				outside[fmt.Sprintf("%08x", w.KillEffect)] = true
			}
			if !class[w.KillEffect] {
				t.Errorf("weapon %08x kill effect %08x is not in the kill effect class", w.Weap, w.KillEffect)
			}
		}
		if has {
			players++
		}
	}
	var list []string
	for id := range distinct {
		list = append(list, fmt.Sprintf("%08x", id))
	}
	t.Logf("%d players; %d weapon models; %d kill effects on %d players and %d weapons, %d distinct %v", len(looks), models, effects, players, len(weapons), len(distinct), list)
	if len(outside) != 2 || !outside["66295a3c"] || !outside["9a449882"] {
		t.Errorf("kill effects outside ocgd +0x88 = %v, want 66295a3c and 9a449882", outside)
	}
	if models != 37 {
		t.Errorf("weapon models = %d, want the Library's 37", models)
	}
}
