// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

func TestPlacedAttachEquipmentPads(t *testing.T) {
	rows := []replay.EquipmentPadDTO{
		{Index: 175, X: 10, Y: 0, Z: 1, Class: "PowerUp", Glow: "59cedc82"},
		{Index: 95, X: 0, Y: 10, Z: 1, Class: "", Glow: "1c491e84"},
		// Placed in the map, but no film pad stands there (Live Fire #96 on 19628ee2): not InFilm.
		{Index: 96, X: 14.76, Y: 22.26, Z: 0.4, Class: "", Glow: "1c491e84"},
	}
	lit := &replay.MapWeaponPads{Pads: []replay.MapWeaponPadDTO{
		{X: 10.2, Y: 0, Z: 1, Family: "powerup"}, {X: 0, Y: 10.1, Z: 1, Family: "equipment"}, {X: 50, Y: 50, Z: 0, Family: "rack"},
	}}
	got := attachEquipmentPads(lit, rows, nil)
	if len(got.EquipmentPads) != 3 {
		t.Fatalf("equipment pads %d", len(got.EquipmentPads))
	}
	if p := got.Pads[0]; p.EquipClass != "PowerUp" || p.EquipGlow != "59cedc82" {
		t.Errorf("power-up spawner: %+v", p)
	}
	if p := got.Pads[1]; p.EquipClass != "" || p.EquipGlow != "1c491e84" {
		t.Errorf("type Any spawner: %+v", p)
	}
	if p := got.Pads[2]; p.EquipGlow != "" {
		t.Errorf("rack far from any pad got %+v", p)
	}
	if e := got.EquipmentPads; !e[0].InFilm || !e[1].InFilm || e[2].InFilm {
		t.Errorf("inFilm %v %v %v, want true true false", e[0].InFilm, e[1].InFilm, e[2].InFilm)
	}
	if rows[0].InFilm {
		t.Error("the caller's rows were written")
	}
	// No lit spawner at all: the rows still reach the viewer.
	if got := attachEquipmentPads(nil, rows, nil); got == nil || len(got.EquipmentPads) != 3 || len(got.Pads) != 0 || got.EquipmentPads[0].InFilm {
		t.Errorf("nil layer: %+v", got)
	}
	if got := attachEquipmentPads(nil, nil, nil); got != nil {
		t.Errorf("no rows: %+v", got)
	}
}

// TestPlacedAttachEquipmentPadsGrenadeSpawnPoints: a grenade dispenser row has no entry in
// `pads.Pads` (buildMapWeaponPads excludes SpawnKindGrenade points from that list by design,
// cmd/infinite-theater-3d/serve_weapons_doc.go:233-235), so before this fix its InFilm always
// stayed false and its glow never drew (65fab3fd). A spawn point of the map variant now confirms
// it directly.
func TestPlacedAttachEquipmentPadsGrenadeSpawnPoints(t *testing.T) {
	rows := []replay.EquipmentPadDTO{
		{Index: 177, X: 3, Y: 4, Z: 0, Class: "Grenade", Glow: "1c491e84"},
		// No spawn point nearby: stays not InFilm, as any other unconfirmed row.
		{Index: 178, X: 50, Y: 50, Z: 0, Class: "Grenade", Glow: "1c491e84"},
	}
	spawns := []mapvar.Vec3{{X: 3.1, Y: 4, Z: 0}}
	got := attachEquipmentPads(nil, rows, spawns)
	if e := got.EquipmentPads; !e[0].InFilm {
		t.Errorf("grenade dispenser with a nearby spawn point: InFilm = %v, want true", e[0].InFilm)
	}
	if e := got.EquipmentPads; e[1].InFilm {
		t.Errorf("grenade dispenser with no nearby spawn point: InFilm = %v, want false", e[1].InFilm)
	}
}

// TestPlacedAttachEquipmentPadsFilmGrenades: a Grenade row no variant spawn point reaches is
// confirmed by the film's own dispenser grenades created at it (matchmaking Recharge 205e48d5, the
// plasma dispenser at (3.10, 5.20, 2.20): 22 film grenades, InFilm false, no blue glow).
func TestPlacedAttachEquipmentPadsFilmGrenades(t *testing.T) {
	rows := []replay.EquipmentPadDTO{
		{Index: 190, X: 3.10, Y: 5.20, Z: 2.20, Class: "Grenade", Glow: "1c491e84"},
		{Index: 191, X: 5.99, Y: 5.54, Z: 2.23, Class: "Grenade", Glow: "1c491e84"},
	}
	items := []replay.GrenadeItem{{T0: 13, X: 3.1, Y: 5.2, Z: 2.2, R: 1, Family: "grenade_plasma", Holder: 1399}}
	got := attachEquipmentPads(nil, rows, filmGrenadePositions(items))
	if e := got.EquipmentPads; !e[0].InFilm {
		t.Errorf("dispenser with film grenades: InFilm = %v, want true", e[0].InFilm)
	}
	if e := got.EquipmentPads; e[1].InFilm {
		t.Errorf("dispenser 2.9 u away with none: InFilm = %v, want false", e[1].InFilm)
	}
}
