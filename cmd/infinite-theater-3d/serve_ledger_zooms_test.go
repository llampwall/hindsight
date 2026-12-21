// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"os"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// zoomRuleFixture is testdata/zoom_rule.json, the fixture the web's scopeLogic.test.ts reads too.
type zoomRuleFixture struct {
	FrameIntervalMs int `json:"frameIntervalMs"`
	Lives           []struct {
		Start   int            `json:"start"`
		End     int            `json:"end"`
		Points  []replay.Point `json:"points"`
		Changes []struct {
			T    float64 `json:"t"`
			From int     `json:"from"`
			To   int     `json:"to"`
		} `json:"changes"`
	} `json:"lives"`
}

func loadZoomRuleFixture(t *testing.T) zoomRuleFixture {
	t.Helper()
	raw, err := os.ReadFile("testdata/zoom_rule.json")
	if err != nil {
		t.Fatal(err)
	}
	var f zoomRuleFixture
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

// The Go level rule gives the web's scopeLevelChanges on the shared fixture, change for change.
func TestZoomLevelChangesMatchWebFixture(t *testing.T) {
	f := loadZoomRuleFixture(t)
	hold := zoomHoldFrames(f.FrameIntervalMs)
	for i, life := range f.Lives {
		got := zoomLevelChanges(life.Points, life.Start, life.End, hold)
		if len(got) != len(life.Changes) {
			t.Fatalf("life %d: %d changes, want %d: %+v", i, len(got), len(life.Changes), got)
		}
		for j, c := range life.Changes {
			if got[j].T != c.T || got[j].From != c.From || got[j].To != c.To {
				t.Fatalf("life %d change %d = %+v, want %+v", i, j, got[j], c)
			}
		}
	}
}

// TestLedgerZoomsOfDocument lists the zoom spans of a replay document saved from the running app's
// `/api/matches/<id>/replay` (path in IT3D_LEDGER_DOC), without a server of this build: what
// `kind=zoom` will answer once the build serves it. Skipped without the variable.
func TestLedgerZoomsOfDocument(t *testing.T) {
	path := os.Getenv("IT3D_LEDGER_DOC")
	if path == "" {
		t.Skip("IT3D_LEDGER_DOC not set")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) < 2 || raw[0] != 0x1f || raw[1] != 0x8b {
		var gz bytes.Buffer
		w := gzip.NewWriter(&gz)
		w.Write(raw)
		w.Close()
		raw = gz.Bytes()
	}
	doc, err := decodeReplayDocument(raw)
	if err != nil {
		t.Fatal(err)
	}
	// A stored document's labels carry no key: the server joins them to the catalog when it serves
	// the document (serve_objectives.go), so the ledger reads them joined.
	cat, err := weapons.LoadLabelCatalog()
	if err != nil {
		t.Fatal(err)
	}
	enrichWeaponLabels(context.Background(), cat, doc)
	out := buildLedger(doc, nil, 0)
	out.window(nil, nil)
	out.filter(ledgerFilter{kinds: []string{"zoom"}})
	for _, e := range out.Events {
		who := ""
		if e.Actor != nil {
			who = e.Actor.Gamertag
		}
		t.Logf("%s %s %s ms=%d end=%v level=%v from=%v inferred=%v", e.ID, e.Type, who, e.Ms, e.Facts["endMs"], e.Facts["level"], e.Facts["weaponFrom"], e.Facts["typeInferred"])
	}
	t.Logf("types %v notes %v", out.Types, out.Notes)
}

// The ledger cuts the fixture's lives into scoped spans, names their weapon by the life's shots and
// leaves a span no shot names without a type.
func TestLedgerZoomSpans(t *testing.T) {
	f := loadZoomRuleFixture(t)
	a, b, c := f.Lives[0], f.Lives[1], f.Lives[2]
	one := 1
	doc := &replay.ReplayDocument{
		MatchID: "05dfe4e9-8a5f-4175-b6f8-457db9b2c630", FrameIntervalMS: f.FrameIntervalMs,
		Tracks: []replay.Track{
			{Slot: 7, XUID: "1", StartFrame: a.Start, EndFrame: a.End, Points: a.Points},
			{Slot: 7, XUID: "1", StartFrame: b.Start, EndFrame: b.End, Points: b.Points},
			{Slot: 8, XUID: "2", StartFrame: c.Start, EndFrame: c.End, Points: c.Points},
		},
		Roster: []replay.RosterEntry{{XUID: "1", Name: "P1"}, {XUID: "2", Name: "P2"}},
		Shots: []replay.Shot{
			{T: 120, Slot: 7, Weapon: "0x1111111100000000"}, // inside span 1
			{T: 400, Slot: 7, Weapon: "0x2222222200000000"}, // after span 2, no hand event between
			{T: 640, Slot: 7, Weapon: "0x1111111100000000"}, // inside span 3
		},
		// A selector flip between the shot at 120 and span 2: emplacement 1 is in hand from 170 on.
		DrawnWeapons: []replay.DrawnWeapon{{T: 170, Slot: 7, D: &one}},
		// Emplacement 1 takes the commando at 450, between the skewer shot at 400 and span 3.
		WeaponChanges: []replay.WeaponChange{{T: 450, Slot: 7, Kind: replay.WeaponTaken, W: "11111111", K: &one}},
		WeaponLabels: map[string]replay.WeaponLabel{
			"0x1111111100000000": {Key: "hinf_vk78_commando"},
			"0x2222222200000000": {Key: "hinf_skewer"},
			"0x11111111":         {Key: "hinf_vk78_commando"},
			"0x22222222":         {Key: "hinf_skewer"},
		},
	}
	out := buildLedger(doc, nil, 0)
	out.window(nil, nil)
	out.filter(ledgerFilter{kinds: []string{"zoom"}})
	type want struct {
		ms, endMs int64
		level     int
		typ, from string
	}
	// The life has no loadout reading, so the hand is the viewer's weaponFromShots: the emplacement
	// in hand (spawn 0, then 1 from the flip at 170) named by the closest shot fired from it.
	wants := []want{
		{110 * 33, 150 * 33, 2, "hinf_vk78_commando", "held"},
		{200 * 33, 11963, 1, "hinf_skewer", "held"}, // 362.515 frames x 33 = 11963 ms
		{520 * 33, 650 * 33, 2, "hinf_vk78_commando", "held"},
		{1000 * 33, 1100 * 33, 1, "", ""}, // a life with no shot of its own: no type
		{1899 * 33, 1950 * 33, 1, "", ""}, // two 0 -> 1 changes under a frame apart: one span
	}
	if len(out.Events) != len(wants) {
		t.Fatalf("%d zoom events, want %d: %+v", len(out.Events), len(wants), out.Events)
	}
	for i, w := range wants {
		e := out.Events[i]
		if e.Ms != w.ms || e.Facts["endMs"] != w.endMs || e.Facts["level"] != w.level || e.Type != w.typ {
			t.Fatalf("zoom %d = ms %d end %v level %v type %q, want %+v", i, e.Ms, e.Facts["endMs"], e.Facts["level"], e.Type, w)
		}
		if got, _ := e.Facts["weaponFrom"].(string); got != w.from {
			t.Fatalf("zoom %d weaponFrom %q, want %q", i, got, w.from)
		}
		if _, inferred := e.Facts["typeInferred"]; inferred {
			t.Fatalf("zoom %d typeInferred set: %+v", i, e.Facts)
		}
		if e.Actor == nil || e.Actor.Gamertag == "" || e.Pos == nil {
			t.Fatalf("zoom %d actor %+v pos %+v", i, e.Actor, e.Pos)
		}
	}
	if out.Events[2].Facts["toLifeEnd"] != true || out.Events[3].Facts["fromLifeStart"] != true {
		t.Fatalf("life bounds: %+v / %+v", out.Events[2].Facts, out.Events[3].Facts)
	}
}

// zoomEventsOf builds the ledger of doc and returns its zoom events.
func zoomEventsOf(t *testing.T, doc *replay.ReplayDocument) []ledgerEvent {
	t.Helper()
	out := buildLedger(doc, nil, 0)
	out.window(nil, nil)
	out.filter(ledgerFilter{kinds: []string{"zoom"}})
	return out.Events
}

// zoomScopePoints scopes in at 200 (two notched points) and holds out at 362.5 (hold 5000/33).
func zoomScopePoints() []replay.Point {
	return []replay.Point{{T: 0, H: 1}, {T: 200, H: 10, S: 1}, {T: 210, H: 11, S: 1}, {T: 1000, H: 12}}
}

// A scope-in is typed by the weapon in hand at its start, not by the life's next shot: the player
// scopes the Bandit (emplacement 0, the keyframe's drawn slot), swaps to the M41 he picked up into
// emplacement 1 while the scope's hold runs out, and fires the M41 next. The old shot rule typed it
// as the M41 (`shotAfter`: the flip is inside the span, so no hand event lies between).
func TestLedgerZoomTypedByHeldWeapon(t *testing.T) {
	zero, one := 0, 1
	doc := &replay.ReplayDocument{
		FrameIntervalMS: 33,
		Tracks:          []replay.Track{{Slot: 9, XUID: "9", StartFrame: 0, EndFrame: 1000, Points: zoomScopePoints()}},
		Roster:          []replay.RosterEntry{{XUID: "9", Name: "P9"}},
		Loadouts:        []replay.Loadout{{T: 0, Slot: 9, W: []string{"0xBBBBBBBB", "0xCCCCCCCC"}, Src: replay.LoadoutSrcBirth, K: []int{0, 1}}},
		WeaponChanges:   []replay.WeaponChange{{T: 50, Slot: 9, Kind: replay.WeaponTaken, W: "4d4d4d4d", From: "cccccccc", K: &one}},
		Inventory:       []replay.Inventory{{T: 150, Slot: 9, D: &zero}},
		DrawnWeapons:    []replay.DrawnWeapon{{T: 220, Slot: 9, D: &one}},
		Shots:           []replay.Shot{{T: 400, Slot: 9, Weapon: "0x4D4D4D4D00000001"}},
		WeaponLabels: map[string]replay.WeaponLabel{
			"0xBBBBBBBB":         {Key: "hinf_bandit_evo"},
			"0xCCCCCCCC":         {Key: "hinf_sidekick"},
			"0x4D4D4D4D":         {Key: "hinf_m41"},
			"0x4D4D4D4D00000001": {Key: "hinf_m41"},
		},
	}
	events := zoomEventsOf(t, doc)
	if len(events) != 1 {
		t.Fatalf("%d zoom events, want 1: %+v", len(events), events)
	}
	e := events[0]
	if e.Ms != 200*33 || e.Type != "hinf_bandit_evo" || e.Facts["weaponFrom"] != "held" {
		t.Fatalf("zoom = ms %d type %q from %v, want ms %d hinf_bandit_evo held", e.Ms, e.Type, e.Facts["weaponFrom"], 200*33)
	}
	if _, inferred := e.Facts["typeInferred"]; inferred {
		t.Fatalf("a held type is not inferred: %+v", e.Facts)
	}
}

// Without a hand the film locates (no loadout reading, and a weapon change of unknown emplacement
// since the birth), the span falls back to the shot rule and says the type is inferred.
func TestLedgerZoomShotRuleWhenHandUnknown(t *testing.T) {
	doc := &replay.ReplayDocument{
		FrameIntervalMS: 33,
		Tracks:          []replay.Track{{Slot: 10, XUID: "10", StartFrame: 0, EndFrame: 1000, Points: zoomScopePoints()}},
		Roster:          []replay.RosterEntry{{XUID: "10", Name: "P10"}},
		WeaponChanges:   []replay.WeaponChange{{T: 50, Slot: 10, Kind: replay.WeaponTaken, W: "11111111"}},
		Shots:           []replay.Shot{{T: 100, Slot: 10, Weapon: "0x1111111100000000"}},
		WeaponLabels:    map[string]replay.WeaponLabel{"0x1111111100000000": {Key: "hinf_vk78_commando"}},
	}
	events := zoomEventsOf(t, doc)
	if len(events) != 1 {
		t.Fatalf("%d zoom events, want 1: %+v", len(events), events)
	}
	e := events[0]
	if e.Type != "hinf_vk78_commando" || e.Facts["weaponFrom"] != "shotBefore" || e.Facts["typeInferred"] != true {
		t.Fatalf("zoom = type %q facts %+v, want hinf_vk78_commando shotBefore typeInferred", e.Type, e.Facts)
	}
}
