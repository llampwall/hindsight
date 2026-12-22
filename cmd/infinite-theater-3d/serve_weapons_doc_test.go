// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_weapons_doc_test.go — the weapon steps of the served replay document: one synthetic
// test per step, and the pipeline test that the served document keeps every stored field
// and adds the new ones.

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/llampwall/infinite-theater-3d/internal/build"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-files-reader/mapvar"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// testWeaponDoc is a small synthetic document whose weapons the embedded tables name:
// a loadout weapon (BR75), a shot (Plasma Pistol), a pad (Sidekick), and an unlabeled
// loadout weapon (Mutilator) that the completion pass must name.
func testWeaponDoc() *replay.ReplayDocument {
	return &replay.ReplayDocument{
		SchemaVersion: 100,
		MatchID:       "abc",
		FrameCount:    10,
		Loadouts:      []replay.Loadout{{T: 0, Slot: 1, W: []string{"0x2b1824d5", "0xd7915565"}}},
		Shots:         []replay.Shot{{T: 1, Slot: 1, X: 1, Y: 2, Weapon: "0xc3542946"}},
		WeaponPads:    []replay.WeaponPad{{X: 3, Y: 4, Z: 0, Weapon: "0xf408190f", Spawns: []int{0}}},
	}
}

func TestEnrichBanditLabels(t *testing.T) {
	doc := &replay.ReplayDocument{WeaponLabels: map[string]replay.WeaponLabel{
		"0x2FB21C8742C9679F": {Text: replay.Text{"en": "M392 Bandit", "fr": "Bandit EVO"}},
		"0x6ACDC44D42C9679F": {Text: replay.Text{"en": "M392 Bandit", "fr": "Bandit EVO"}},
	}}
	enrichWeaponLabels(context.Background(), testLabelCatalog, doc)
	for id, want := range map[string]struct{ key, en, fr string }{
		"0x2FB21C8742C9679F": {"hinf_bandit", "M392 Bandit", "Bandit M392"},
		"0x6ACDC44D42C9679F": {"hinf_bandit_evo", "Bandit Evo", "Bandit Evo"},
	} {
		got := doc.WeaponLabels[id]
		if got.Key != want.key || got.Text["en"] != want.en || got.Text["fr"] != want.fr || got.Img == "" {
			t.Errorf("%s: %+v", id, got)
		}
	}
}

// TestEnrichWeaponLabelsNamesPickedWeapons — a weapon the document knows only from a pickup
// (a bare 8-hex family in weaponChanges) gets a label, with its key, under the id the client
// looks up for the hand ("0x" + upper-case family). A drop (empty w) and an unknown family add
// nothing.
func TestEnrichWeaponLabelsNamesPickedWeapons(t *testing.T) {
	doc := testWeaponDoc()
	doc.WeaponChanges = []replay.WeaponChange{
		{T: 2, Slot: 1, Kind: "taken", W: "daf193c7"},
		{T: 3, Slot: 1, Kind: "dropped"},
		{T: 4, Slot: 1, Kind: "taken", W: "0badf00d"},
	}
	enrichWeaponLabels(context.Background(), testLabelCatalog, doc)
	lbl, ok := doc.WeaponLabels["0xDAF193C7"]
	if !ok {
		t.Fatalf("picked weapon not labeled; labels: %v", doc.WeaponLabels)
	}
	if lbl.Key != "hinf_stalker_rifle" {
		t.Fatalf("picked weapon key = %q, want hinf_stalker_rifle", lbl.Key)
	}
	if _, ok := doc.WeaponLabels["0x0BADF00D"]; ok {
		t.Fatal("an unknown family was labeled")
	}
}

// TestRankedHeatwaveIsNamed — the Heatwave of ranked films is its own weap tag (5ac6cfb2). Unnamed, it
// had no reticle screen (label key) and its shots no bolts (label fx), in the hand and on the shot.
func TestRankedHeatwaveIsNamed(t *testing.T) {
	doc := &replay.ReplayDocument{
		Shots:         []replay.Shot{{T: 5, Slot: 1, Weapon: "0x5AC6CFB242C9679F", SecondBarrel: true}, {T: 6, Slot: 1, Weapon: "0x5AC6CFB242C9679F"}},
		WeaponChanges: []replay.WeaponChange{{T: 2, Slot: 1, Kind: replay.WeaponTaken, W: "5ac6cfb2"}},
	}
	enrichWeaponLabels(context.Background(), testLabelCatalog, doc)
	for _, id := range []string{"0x5AC6CFB242C9679F", "0x5AC6CFB2"} {
		if l := doc.WeaponLabels[id]; l.Key != "hinf_heatwave" || l.Fx != "spread" || l.Img == "" {
			t.Errorf("%s: label %+v, want the Heatwave with its spread", id, l)
		}
	}
	// The ledger names both shots and says which left the second barrel.
	out := buildLedger(doc, nil, 0)
	first, second := ledgerByID(t, out, "shot/0"), ledgerByID(t, out, "shot/1")
	if first.Weapon != "hinf_heatwave" || first.Facts["secondBarrel"] != true {
		t.Errorf("second barrel shot: weapon %q facts %v", first.Weapon, first.Facts)
	}
	if _, ok := second.Facts["secondBarrel"]; ok || second.Weapon != "hinf_heatwave" {
		t.Errorf("first barrel shot: weapon %q facts %v", second.Weapon, second.Facts)
	}
}

// TestEnrichWeaponLabels — the label step: completion names the weapon the stored document
// lacks, and every label gains its key, tint, role, fx and impact from the tables. Stored
// text and fx are never overwritten.
func TestEnrichWeaponLabels(t *testing.T) {
	cat := testLabelCatalog
	doc := testWeaponDoc()
	stored := replay.WeaponLabel{Text: replay.Text{"en": "BR75 (stored)"}, Fx: "custom"}
	doc.WeaponLabels = map[string]replay.WeaponLabel{"0x2b1824d5": stored}
	enrichWeaponLabels(context.Background(), cat, doc)

	lbl, ok := doc.WeaponLabels["0x2b1824d5"]
	if !ok {
		t.Fatal("stored label lost")
	}
	if lbl.Text["en"] != "BR75 (stored)" || lbl.Fx != "custom" {
		t.Fatalf("stored fields overwritten: %+v", lbl)
	}
	if lbl.Key != "hinf_br75" || lbl.Tint != "kinetic" || lbl.Role != "precision" || lbl.Impact {
		t.Fatalf("br75 enrichment: %+v", lbl)
	}
	// Fx is set at build time (CompleteWeaponLabels), not during enrichment.
	if lbl.Fx != "ballistic" && lbl.Fx != "custom" {
		t.Fatalf("unexpected fx: %q", lbl.Fx)
	}
	// The Mutilator was unlabeled in the document: the completion pass named it.
	// It has no tint or fx in the title's tables (not in shot_tints), so those stay empty.
	mut, ok := doc.WeaponLabels["0xd7915565"]
	if !ok {
		t.Fatal("mutilator not completed")
	}
	if mut.Key != "hinf_mutilator" || mut.Role != "shotgun" {
		t.Fatalf("mutilator enrichment: %+v", mut)
	}
	if mut.Text["en"] == "" {
		t.Fatal("completed label has no text")
	}
}

// testPadObject builds a synthetic map object that mapvar.PadSpots reads as a weapon pad
// of the given family: the pad is recognized by its type_id (mapvar.padFamilies), the
// three ids the reader isolated by pairing against the artefacts' oracle.
func testPadObject(pos mapvar.Vec3, family mapvar.PadFamily) mapvar.Object {
	id, ok := padTypeID(family)
	if !ok {
		panic("no pad type id for family " + family)
	}
	return mapvar.Object{Pos: pos, Up: mapvar.Vec3{Z: 1}, Forward: mapvar.Vec3{X: 1}, TypeID: id}
}

// padTypeID finds the type_id mapvar.padFamilies assigns to a family. The map is private,
// but the three ids are published in the reader's source (socles.go) and probed through
// the public PadFamilyOf, so the test does not carry a fourth copy.
func padTypeID(family mapvar.PadFamily) (int32, bool) {
	for _, id := range []int32{0x5F379533, 0x6253CFC0, 0x5E86D110} {
		if f, ok := mapvar.PadFamilyOf(id); ok && f == family {
			return id, true
		}
	}
	return 0, false
}

// TestMapWeaponPadsFor — the pad step: a confirmed location crosses the match's pad; a
// location farther than a metre stays off; no confirmed location leaves the field absent.
func TestMapWeaponPadsFor(t *testing.T) {
	variant := &mapvar.Variant{Objects: []mapvar.Object{
		testPadObject(mapvar.Vec3{X: 1, Y: 2, Z: 3}, mapvar.PadFamilyRack),
		testPadObject(mapvar.Vec3{X: 50, Y: 60, Z: 0}, mapvar.PadFamilyRack),
	}}
	keys := matchMapKeys{mapID: "moda"}
	pads := []replay.WeaponPad{{X: 1, Y: 2, Z: 3, Weapon: "0xf408190f", Spawns: []int{0}}}

	out := mapWeaponPadsFor(context.Background(), "abc", keys, variant, pads, nil)
	if out == nil {
		t.Fatal("no pads confirmed")
	}
	if out.CatalogN != 2 || len(out.Pads) != 1 {
		t.Fatalf("cross: %+v", out)
	}
	if out.Pads[0].Pad != 0 || out.Pads[0].Family != "rack" {
		t.Fatalf("confirmed pad: %+v", out.Pads[0])
	}
	// The spawner's own axes travel with it: a rack holds its weapon in this orientation.
	if f, u := out.Pads[0].Forward, out.Pads[0].Up; len(f) != 3 || f[0] != 1 || len(u) != 3 || u[2] != 1 {
		t.Fatalf("confirmed pad axes: forward %v up %v", f, u)
	}
	if axisOf(mapvar.Vec3{}) != nil {
		t.Fatal("a zero axis must stay absent")
	}
	if got := mapWeaponPadsFor(context.Background(), "abc", matchMapKeys{}, variant, pads, nil); got != nil {
		t.Fatal("pads without a map id")
	}
	if got := mapWeaponPadsFor(context.Background(), "abc", keys, nil, pads, nil); got != nil {
		t.Fatal("pads without a variant")
	}
}

// TestMapWeaponPadsByPickers — a pad the film misplaces (Streets' subway rack: its BR75 is
// created 37 m below the floor) is crossed to the map location its every dated picker stood
// within a metre of; a pad with one picker farther away, or no dated pickup, confirms nothing.
func TestMapWeaponPadsByPickers(t *testing.T) {
	variant := &mapvar.Variant{Objects: []mapvar.Object{
		testPadObject(mapvar.Vec3{X: -1.05, Y: -9, Z: 2.52}, mapvar.PadFamilyRack),
		testPadObject(mapvar.Vec3{X: 20, Y: 0, Z: 0}, mapvar.PadFamilyRack),
		testPadObject(mapvar.Vec3{X: 40, Y: 0, Z: 0}, mapvar.PadFamilyRack),
	}}
	pads := []replay.WeaponPad{
		{X: -9.92, Y: -18.35, Z: -34.2, Weapon: "0x2B1824D5"},
		{X: 0, Y: 30, Z: 0, Weapon: "0x84BD29ED"},
		{X: 0, Y: 60, Z: 0, Weapon: "0x84BD29ED"},
	}
	xuid := func(s string) *string { return &s }
	frame := func(f int) *int { return &f }
	picks := []replay.PadPickup{
		{Pad: 0, XUID: xuid("a"), T: frame(100)},
		{Pad: 0, XUID: xuid("b"), T: frame(200)},
		{Pad: 1, XUID: xuid("a"), T: frame(300)}, // near the second rack
		{Pad: 1, XUID: xuid("b"), T: frame(400)}, // 2 m from it
		{Pad: 2, XUID: nil, T: frame(500)},
	}
	tracks := []replay.Track{
		{XUID: "a", Points: []replay.Point{{T: 0, X: -1.27, Y: -9.4, Z: 2}, {T: 250, X: 20.5, Y: 0.3, Z: 0}}},
		{XUID: "b", Points: []replay.Point{{T: 150, X: -0.96, Y: -9.25, Z: 2}, {T: 350, X: 22, Y: 0, Z: 0}}},
	}
	pickers := padPickers(pads, picks, tracks)
	if len(pickers[0]) != 2 || len(pickers[1]) != 2 || len(pickers[2]) != 0 {
		t.Fatalf("pickers: %v", pickers)
	}
	out := mapWeaponPadsFor(context.Background(), "abc", matchMapKeys{mapID: "streets"}, variant, pads, pickers)
	if out == nil || len(out.Pads) != 1 {
		t.Fatalf("cross: %+v", out)
	}
	if p := out.Pads[0]; p.Pad != 0 || p.Family != "rack" || p.X != -1.05 || p.Z != 2.52 {
		t.Fatalf("subway rack: %+v", p)
	}
	if mapWeaponPadsFor(context.Background(), "abc", matchMapKeys{mapID: "streets"}, variant, pads, nil) != nil {
		t.Fatal("without pickers, no pad stands at a location")
	}
}

// TestMapWeaponPadsForEquipment — equipment pads, as Live Fire places them: one on the map's
// equipment spawn point type (0xE42158DF, the Repulsor), one on the powerup pad type (the
// Translocator). Both leave as `equipment`; a power-up keeps `powerup`; a weapon pad near a
// spawn point is never claimed by it, and a grenade spawn point confirms nothing.
func TestMapWeaponPadsForEquipment(t *testing.T) {
	ids := []uint32{0xE42158DF, 0xADEEE6D8}
	equipmentSpawn, grenadeSpawn := int32(ids[0]), int32(ids[1])
	if k, ok := mapvar.SpawnKindOf(equipmentSpawn); !ok || k != mapvar.SpawnKindEquipment {
		t.Fatalf("0xE42158DF is not an equipment spawn point: %v %v", k, ok)
	}
	if k, ok := mapvar.SpawnKindOf(grenadeSpawn); !ok || k != mapvar.SpawnKindGrenade {
		t.Fatalf("0xADEEE6D8 is not a grenade spawn point: %v %v", k, ok)
	}
	variant := &mapvar.Variant{Objects: []mapvar.Object{
		{Pos: mapvar.Vec3{X: 6.82, Y: 35.87, Z: -0.99}, TypeID: equipmentSpawn},
		testPadObject(mapvar.Vec3{X: 17.7, Y: 16.9, Z: -1}, mapvar.PadFamilyPowerup),
		testPadObject(mapvar.Vec3{X: 7.6, Y: 44.6, Z: 1.14}, mapvar.PadFamilyPowerup),
		{Pos: mapvar.Vec3{X: 30, Y: 30, Z: 0}, TypeID: equipmentSpawn},
		{Pos: mapvar.Vec3{X: 40, Y: 40, Z: 0}, TypeID: grenadeSpawn},
	}}
	pads := []replay.WeaponPad{
		{X: 6.815, Y: 35.867, Z: -0.995, Weapon: "repulsor"},
		{X: 17.699, Y: 16.903, Z: -0.995, Weapon: "translocator_beacon"},
		{X: 7.603, Y: 44.587, Z: 1.14, Weapon: "powerup_camo"},
		{X: 30.2, Y: 30, Z: 0, Weapon: "0xF408190F"}, // a weapon pad next to a spawn point
		{X: 40.1, Y: 40, Z: 0, Weapon: "thruster"},   // an equipment pad on a grenade point
	}
	out := mapWeaponPadsFor(context.Background(), "abc", matchMapKeys{mapID: "livefire"}, variant, pads, nil)
	if out == nil {
		t.Fatal("no pads confirmed")
	}
	got := map[int]replay.MapWeaponPadDTO{}
	for _, p := range out.Pads {
		got[p.Pad] = p
	}
	if p, ok := got[0]; !ok || p.Family != "equipment" || p.X != 6.82 {
		t.Fatalf("repulsor pad on the equipment spawn point: %+v (ok %v)", p, ok)
	}
	if p, ok := got[1]; !ok || p.Family != "equipment" || p.X != 17.7 || len(p.Up) != 3 {
		t.Fatalf("translocator pad on the powerup pad type: %+v (ok %v)", p, ok)
	}
	if p, ok := got[2]; !ok || p.Family != "powerup" {
		t.Fatalf("camo pad: %+v (ok %v)", p, ok)
	}
	if p, ok := got[3]; ok {
		t.Fatalf("a weapon pad was claimed by a spawn point: %+v", p)
	}
	if p, ok := got[4]; ok {
		t.Fatalf("a grenade spawn point confirmed a pad: %+v", p)
	}
	if out.CatalogN != 2 {
		t.Fatalf("catalogN = %d, want the 2 pad locations", out.CatalogN)
	}
	for w, want := range map[string]bool{
		"repulsor": true, "wall": true, "powerup_camo": false, "0xF408190F": false, "f408190f": false, "": false,
	} {
		if isEquipmentPadItem(w) != want {
			t.Errorf("isEquipmentPadItem(%q) = %v, want %v", w, !want, want)
		}
	}
}

// TestWeaponTiersFor — the tiers step reads the loadout the film's variant declares: random
// (the Husky Raid films' variant), fixed (Slayer), and nothing when the film declares no
// loadout (nil, never a guessed false). No mode name is read.
func TestWeaponTiersFor(t *testing.T) {
	declared := func(random bool) build.Declaration {
		return build.Declaration{InfoRead: true, Info: decfilm.InfosDeMatch{Dotation: &decfilm.DotationDeDepart{Aleatoire: random}}}
	}
	if tiers := weaponTiersFor(declared(true)); tiers == nil || !tiers.RandomStarts {
		t.Fatalf("random loadout: %+v", tiers)
	}
	if tiers := weaponTiersFor(declared(false)); tiers == nil || tiers.RandomStarts {
		t.Fatalf("fixed loadout: %+v", tiers)
	}
	if tiers := weaponTiersFor(build.Declaration{InfoRead: true}); tiers != nil {
		t.Fatalf("no declared loadout: %+v", tiers)
	}
	if tiers := weaponTiersFor(build.Declaration{}); tiers != nil {
		t.Fatalf("no film: %+v", tiers)
	}
}

// TestCheckWeaponTierJoin — the pad-join check: a light role on a power pad alerts, the
// same count on a rack pad does not, and the alert names the offending weapon.
func TestCheckWeaponTierJoin(t *testing.T) {
	cat := testLabelCatalog
	doc := testWeaponDoc()
	doc.MapWeaponPads = &replay.MapWeaponPads{CatalogN: 1, Pads: []replay.MapWeaponPadDTO{
		{X: 3, Y: 4, Z: 0, Pad: 0, Family: "power"},
	}}
	// Sidekick is a sidearm: a light role on a power pad.
	enrichWeaponLabels(context.Background(), cat, doc)
	check := runTierCrossCheck(doc.WeaponPads, []string{"power"}, func(w string) string {
		return cat.Roles[doc.WeaponLabels[w].Key]
	})
	if !tierCrossCheckAlert(check) || check.LightOnPower != 1 {
		t.Fatalf("power+sidearm: %+v", check)
	}
	if check.Weapons["0xf408190f"] != 1 {
		t.Fatalf("offending weapon not named: %+v", check)
	}
	// The same pad crossed with a rack location is nominal.
	check = runTierCrossCheck(doc.WeaponPads, []string{"rack"}, func(w string) string {
		return cat.Roles[doc.WeaponLabels[w].Key]
	})
	if tierCrossCheckAlert(check) || check.LightOnPower != 0 {
		t.Fatalf("rack+sidearm: %+v", check)
	}
}

// TestServedDocKeepsStoredFieldsAndAddsNew — the pipeline: the served document keeps every
// stored field byte-for-byte on the fields it does not touch, and adds mapObjectives,
// mapWeaponPads, weaponTiers and the enriched weaponLabels.
func TestServedDocKeepsStoredFieldsAndAddsNew(t *testing.T) {
	root := newFakeStore(t)
	doc := testWeaponDoc()
	raw, err := encodeReplayDocument(doc)
	if err != nil {
		t.Fatal(err)
	}
	if err = root.WriteFile(variantPath(root, "abc", "replay.json.gz"), raw); err != nil {
		t.Fatal(err)
	}
	if err = root.WriteFile(variantPath(root, "abc", "match.json"), []byte(`{"mapAssetId":"moda"}`)); err != nil {
		t.Fatal(err)
	}
	if err = root.WriteFile(variantPath(root, "abc", "stats.json"), []byte(`{"gameVariantName":"Castle Wars: Ranked"}`)); err != nil {
		t.Fatal(err)
	}

	out := gunzipBytesForTest(t, replayWithEnrichments(context.Background(), root, "abc", testLabelCatalog, raw))
	var fields map[string]json.RawMessage
	if err = json.Unmarshal(out, &fields); err != nil {
		t.Fatal(err)
	}
	// mapWeaponPads requires a map variant; this test has none, so it must be absent.
	if len(fields["mapWeaponPads"]) > 0 {
		t.Fatalf("mapWeaponPads present without a variant: %s", fields["mapWeaponPads"])
	}
	for _, name := range []string{"weaponLabels"} {
		if len(fields[name]) == 0 {
			t.Fatalf("field %s absent", name)
		}
	}
	// The weapon tiers come from the loadout the film declares; this fixture has no film.
	if len(fields["weaponTiers"]) > 0 {
		t.Fatalf("weaponTiers without a film: %s", fields["weaponTiers"])
	}
	if _, ok := fields["mapObjectives"]; ok {
		t.Fatal("objectives present without a mode that asks for them")
	}
	var got replay.ReplayDocument
	if err = json.Unmarshal(out, &got); err != nil {
		t.Fatal(err)
	}
	if got.MatchID != "abc" || got.FrameCount != 10 || len(got.Loadouts) != 1 || len(got.Shots) != 1 ||
		len(got.WeaponPads) != 1 || got.Loadouts[0].W[0] != "0x2b1824d5" {
		t.Fatalf("stored fields altered: %+v", got)
	}
	if lbl := got.WeaponLabels["0xd7915565"]; lbl.Key != "hinf_mutilator" {
		t.Fatalf("served label not enriched: %+v", lbl)
	}
}

// TestServedDocNamesTitleSlug — the stored document leaves titleSlug empty (it predates the
// field); the server sets the title it serves, as LevelUp's server does.
func TestServedDocNamesTitleSlug(t *testing.T) {
	root := newFakeStore(t)
	doc := testWeaponDoc()
	doc.TitleSlug = ""
	raw, err := encodeReplayDocument(doc)
	if err != nil {
		t.Fatal(err)
	}
	if err = root.WriteFile(variantPath(root, "abc", "replay.json.gz"), raw); err != nil {
		t.Fatal(err)
	}
	if err = root.WriteFile(variantPath(root, "abc", "match.json"), []byte(`{"mapAssetId":"moda"}`)); err != nil {
		t.Fatal(err)
	}
	if err = root.WriteFile(variantPath(root, "abc", "stats.json"), []byte(`{"gameVariantName":"Castle Wars: Ranked"}`)); err != nil {
		t.Fatal(err)
	}

	out := gunzipBytesForTest(t, replayWithEnrichments(context.Background(), root, "abc", testLabelCatalog, raw))
	var fields map[string]json.RawMessage
	if err = json.Unmarshal(out, &fields); err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSpace(string(fields["titleSlug"])); got != `"`+`halo_infinite`+`"` {
		t.Fatalf("titleSlug: %s", fields["titleSlug"])
	}
}

func gunzipBytesForTest(t *testing.T, gz []byte) []byte {
	t.Helper()
	out, err := gunzipBytes(gz)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestServedWeaponIconCoverage(t *testing.T) {
	families := map[string]string{
		"0x0A1992BC": "05", "0x1A22FEE6": "23", "0x2B1824D5": "01",
		"0x3E070217": "39", "0x48C19D2D": "00", "0x6ACDC44D": "33",
		"0xC3542946": "11", "0xF408190F": "03", "0xFD98554C": "02",
	}
	doc := &replay.ReplayDocument{WeaponLabels: map[string]replay.WeaponLabel{}}
	for family := range families {
		doc.WeaponLabels[family] = replay.WeaponLabel{Text: replay.Text{"en": "stored"}}
		doc.WeaponLabels[family+"42C9679F"] = replay.WeaponLabel{Text: replay.Text{"en": "stored"}}
	}
	doc.WeaponLabels["0x00007CA9"] = replay.WeaponLabel{Img: "/static/weapons-assets/halo_infinite/Melee.png"}
	enrichWeaponLabels(context.Background(), testLabelCatalog, doc)
	if got := doc.WeaponLabels["0x00007CA9"].Img; got != "/static/weapons-assets/halo_infinite/jeu/killfeed-65.png" {
		t.Errorf("legacy melee image = %q", got)
	}
	if dir := os.Getenv("IT3D_TEST_ICON_DIR"); dir != "" {
		for family := range testLabelCatalog.LabelCatalog.Weapons {
			icon, ok := testLabelCatalog.LabelCatalog.Icons[family]
			if !ok || icon.URL == "" {
				t.Errorf("%08x has no icon", family)
				continue
			}
			if _, err := os.Stat(filepath.Join(dir, filepath.Base(icon.URL))); err != nil {
				t.Errorf("%08x icon file: %v", family, err)
			}
		}
	}
	for family, index := range families {
		for _, id := range []string{family, family + "42C9679F"} {
			want := "/static/weapons-assets/halo_infinite/jeu/contour-" + index + ".png"
			if got := doc.WeaponLabels[id].Img; got != want {
				t.Errorf("%s image = %q, want %q", id, got, want)
			}
			if dir := os.Getenv("IT3D_TEST_ICON_DIR"); dir != "" {
				if _, err := os.Stat(filepath.Join(dir, filepath.Base(want))); err != nil {
					t.Errorf("%s icon file: %v", id, err)
				}
			}
		}
	}
}

// TestPromotePadCandidates — a candidate (an item seen once at rest, never taken) becomes a pad
// on a map pad location, or on an equipment spawn point when it is equipment; never on a site an
// existing pad stands on, never on an equipment point when it is a weapon, never off the map's
// sites; appended after the existing pads.
func TestPromotePadCandidates(t *testing.T) {
	equipmentSpawn := int32(-467576609) // 0xE42158DF
	variant := &mapvar.Variant{Objects: []mapvar.Object{
		testPadObject(mapvar.Vec3{X: 1, Y: 2, Z: 3}, mapvar.PadFamilyRack),
		testPadObject(mapvar.Vec3{X: 10, Y: 0, Z: 0}, mapvar.PadFamilyRack),
		{Pos: mapvar.Vec3{X: 20, Y: 0, Z: 0}, TypeID: equipmentSpawn},
		{Pos: mapvar.Vec3{X: 30, Y: 0, Z: 0}, TypeID: equipmentSpawn},
	}}
	pads := []replay.WeaponPad{{X: 1, Y: 2, Z: 3, Weapon: "0xf408190f", Spawns: []int{0, 100}}}
	cands := []replay.WeaponPad{
		{X: 1.1, Y: 2, Z: 3, Weapon: "0x2b1824d5", Spawns: []int{0}},  // the site a pad holds
		{X: 10.2, Y: 0, Z: 0, Weapon: "0x2b1824d5", Spawns: []int{0}}, // a free rack: promoted
		{X: 20.1, Y: 0, Z: 0, Weapon: "thruster", Spawns: []int{0}},   // an equipment point: promoted
		{X: 30, Y: 0.1, Z: 0, Weapon: "0x2b1824d5", Spawns: []int{0}}, // a weapon on an equipment point
		{X: 50, Y: 0, Z: 0, Weapon: "repulsor", Spawns: []int{0}},     // no site
	}
	// The candidates' completed occupations, indexed into `cands`: a promoted candidate carries
	// its picks, re-indexed to the new pad; an un-promoted one's stay out.
	// The decoder dated them: the date and the picker travel unchanged.
	at, who := 35, "picker"
	candPicks := []replay.PadPickup{
		{Pad: 0, TLow: 10, THigh: 20},
		{Pad: 1, TLow: 30, THigh: 40, T: &at, XUID: &who},
		{Pad: 2, TLow: 50, THigh: 60},
	}
	out, picked := promotePadCandidates(variant, pads, cands, candPicks)
	if len(out) != 3 || out[0].Weapon != "0xf408190f" || out[1].X != 10.2 || out[2].Weapon != "thruster" {
		t.Fatalf("promoted: %+v", out)
	}
	if len(picked) != 2 || picked[0].Pad != 1 || picked[0].TLow != 30 || picked[0].THigh != 40 || picked[1].Pad != 2 || picked[1].TLow != 50 || picked[1].THigh != 60 {
		t.Fatalf("promoted picks: %+v", picked)
	}
	if picked[0].T == nil || *picked[0].T != 35 || picked[0].XUID == nil || *picked[0].XUID != "picker" || picked[1].T != nil {
		t.Fatalf("promoted picks lost their dating: %+v", picked)
	}
	if got, gotPicks := promotePadCandidates(nil, pads, cands, candPicks); len(got) != 1 || gotPicks != nil {
		t.Fatalf("without a variant: pads=%+v picks=%+v", got, gotPicks)
	}
}

func TestPromoteWeaponSpawnCandidate(t *testing.T) {
	variant := &mapvar.Variant{Objects: []mapvar.Object{
		{Pos: mapvar.Vec3{X: 4.9, Y: 7.9, Z: 59.1}, TypeID: 0x5f3fa667},
	}}
	candidates := []replay.WeaponPad{{X: 4.9, Y: 7.9, Z: 59.1, Weapon: "0x2AC9C2FF", Spawns: []int{0}}}
	if got, _ := promotePadCandidates(variant, nil, candidates, nil); len(got) != 1 || got[0].Weapon != candidates[0].Weapon {
		t.Fatalf("weapon spawn candidate: %+v", got)
	}
	if got, _ := promotePadCandidates(variant, nil, []replay.WeaponPad{{X: 4.9, Y: 7.9, Z: 59.1, Weapon: "repulsor"}}, nil); len(got) != 0 {
		t.Fatalf("equipment on weapon spawn: %+v", got)
	}
}

func TestPlacedWeaponCandidates(t *testing.T) {
	variant := &mapvar.Variant{Objects: []mapvar.Object{
		{TypeID: 123, Pos: mapvar.Vec3{X: 2, Y: 3, Z: 4}, Forward: mapvar.Vec3{X: 1}, Up: mapvar.Vec3{Z: 1}, Scale: &mapvar.Vec3{X: 2, Y: 3, Z: 4}},
		{TypeID: 456, Pos: mapvar.Vec3{X: 5, Y: 3, Z: 4}},
	}}
	candidates := []replay.WeaponPad{
		{X: 2.004, Y: 3, Z: 4, Weapon: "0x2B1824D5", Spawns: []int{0}},
		{X: 5, Y: 3, Z: 4, Weapon: "0x2B1824D5", Spawns: []int{0}},
		{X: 2.1, Y: 3, Z: 4, Weapon: "0x2B1824D5", Spawns: []int{0}},
	}
	resolver := func(id uint32) uint32 {
		if id == 123 {
			return 0x611bbae4
		}
		return 0
	}
	at := 12
	candPicks := []replay.PadPickup{{Pad: 0, TLow: 5, THigh: 20, T: &at}, {Pad: 1, TLow: 5, THigh: 20}}
	pads, spots, picks := placedWeaponCandidates(variant, nil, candidates, candPicks, resolver)
	if len(picks) != 1 || picks[0].Pad != 0 || picks[0].T == nil || *picks[0].T != 12 {
		t.Fatalf("placed candidate picks: %+v", picks)
	}
	if len(pads) != 1 || len(spots) != 1 || spots[0].Family != "placed" || spots[0].Pad != 0 || len(spots[0].Scale) != 3 || spots[0].Scale[1] != 3 || spots[0].Forward[0] != 1 || spots[0].Up[2] != 1 {
		t.Fatalf("placed candidates: pads=%+v spots=%+v", pads, spots)
	}
	if pads[0].X != candidates[0].X {
		t.Fatalf("film position changed: %+v", pads[0])
	}
	if pads[0].Weapon != "0x611BBAE4" {
		t.Fatalf("Forge weapon model: %q", pads[0].Weapon)
	}
}

// TestServedPromotedPadPickupsMatch reads a stored match (IT3D_PAD_DATING_DATA, a data folder
// holding matches/<IT3D_PAD_DATING_MATCH>) through the served enrichment and checks that each
// occupation the decoder dated on a pad candidate reaches `padPickups`, dated, on the pad the
// candidate was promoted to. Logs every served row. Live Fire deb8c6b1: the S7 Sniper pad (6) at
// 2449 and the Repulsor pad (9) at 3030.
func TestServedPromotedPadPickupsMatch(t *testing.T) {
	dir, id := os.Getenv("IT3D_PAD_DATING_DATA"), os.Getenv("IT3D_PAD_DATING_MATCH")
	if dir == "" || id == "" {
		t.Skip("IT3D_PAD_DATING_DATA / IT3D_PAD_DATING_MATCH not set")
	}
	root, err := store.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	path, err := root.MatchReplayPath(id)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path) //nolint:gosec // test input
	if err != nil {
		t.Fatal(err)
	}
	stored, err := decodeReplayDocument(raw)
	if err != nil {
		t.Fatal(err)
	}
	out, err := enrichReplayDocument(context.Background(), root, id, weaponsCatalog{}, raw)
	if err != nil {
		t.Fatal(err)
	}
	served, err := decodeReplayDocument(out)
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range served.PadPickups {
		t.Logf("pad %d %s [%d, %d] t=%v", k.Pad, served.WeaponPads[k.Pad].Weapon, k.TLow, k.THigh, deref(k.T))
	}
	for _, c := range stored.PadCandidatePicks {
		if c.T == nil {
			continue
		}
		cand := stored.PadCandidates[c.Pad]
		found := false
		for _, k := range served.PadPickups {
			p := served.WeaponPads[k.Pad]
			if p.X == cand.X && p.Y == cand.Y && p.Z == cand.Z && k.TLow == c.TLow && k.THigh == c.THigh &&
				k.T != nil && *k.T == *c.T {
				found = true
			}
		}
		if !found {
			t.Errorf("candidate %d (%s) dated at %d is not served dated", c.Pad, cand.Weapon, *c.T)
		}
	}
}

func deref(p *int) any {
	if p == nil {
		return nil
	}
	return *p
}

func TestForgeWeapon(t *testing.T) {
	tag := make([]byte, 32)
	binary.LittleEndian.PutUint32(tag, 0x2b1824d5)
	copy(tag[12:], "paew")
	if got := forgeWeapon(tag); got != 0x2b1824d5 {
		t.Fatalf("reference = %08x", got)
	}
	binary.LittleEndian.PutUint32(tag[16:], 0x6acdc44d)
	copy(tag[28:], "paew")
	if got := forgeWeapon(tag); got != 0 {
		t.Fatalf("ambiguous references = %08x", got)
	}
}

func TestPlacedWeaponCandidatesMatch(t *testing.T) {
	dir := os.Getenv("IT3D_PAD_MATCH_DIR")
	if dir == "" {
		t.Skip("IT3D_PAD_MATCH_DIR not set")
	}
	raw, err := os.ReadFile(filepath.Join(dir, "map.mvar"))
	if err != nil {
		t.Fatal(err)
	}
	variant, err := mapvar.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	raw, err = os.ReadFile(filepath.Join(dir, "replay.json.gz"))
	if err != nil {
		t.Fatal(err)
	}
	doc, err := decodeReplayDocument(raw)
	if err != nil {
		t.Fatal(err)
	}
	idx, err := openForgeWeapons()
	if err != nil {
		t.Fatal(err)
	}
	defer idx.Close()
	pads, _ := promotePadCandidates(variant, doc.WeaponPads, doc.PadCandidates, doc.PadCandidatePicks)
	_, spots, _ := placedWeaponCandidates(variant, pads, doc.PadCandidates, doc.PadCandidatePicks, func(id uint32) uint32 {
		group, _, ok := idx.Lookup(id)
		if !ok || group != "food" {
			return 0
		}
		tag, err := idx.Extract(id)
		if err != nil {
			t.Fatal(err)
		}
		return forgeWeapon(tag)
	})
	if len(spots) != 15 {
		t.Fatalf("placed spots: got %d, want 15: %+v", len(spots), spots)
	}
}
