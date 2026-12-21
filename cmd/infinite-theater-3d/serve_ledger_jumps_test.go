// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"net/http/httptest"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// TestLedgerJumpsAndShotsByWeapon — the document's jump actions are ledger events of kind jump
// (a reload is now a ledger kind of its own, never a jump), and the shots' weapons are listed in
// `types` as shot/<weapon> and filter with type=<weapon>.
func TestLedgerJumpsAndShotsByWeapon(t *testing.T) {
	doc := &replay.ReplayDocument{
		FrameIntervalMS: 33,
		Tracks:          []replay.Track{{Slot: 1, XUID: "1000", Points: []replay.Point{{T: 0}, {T: 100}}}},
		Actions:         []replay.PlayerAction{{T: 10, Slot: 1, Kind: "jump"}, {T: 11, Slot: 1, Kind: "reload"}, {T: 12, Slot: 1, Kind: "jump"}},
		Shots:           []replay.Shot{{T: 20, Slot: 1, Weapon: "0xAA"}, {T: 21, Slot: 1, Weapon: "0xBB"}, {T: 22, Slot: 1, Weapon: "0xAA"}},
		WeaponLabels:    map[string]replay.WeaponLabel{"0xAA": {Key: "hinf_br75"}, "0xBB": {Key: "hinf_bandit"}},
	}
	query := func(q string) ledgerResponse {
		out := buildLedger(doc, nil, 0)
		out.window(nil, nil)
		out.filter(ledgerFilterOf(httptest.NewRequest("GET", "/api/matches/x/ledger"+q, nil)))
		return out
	}
	if out := query("?kind=jump"); len(out.Events) != 2 || out.Events[0].ID != "action/0" || out.Events[1].ID != "action/2" || out.Counts["reload"] != 0 {
		t.Fatalf("jumps = %+v", out.Events)
	}
	if out := query("?kind=reload"); len(out.Events) != 1 || out.Events[0].ID != "action/1" {
		t.Fatalf("reload is now a ledger kind: %+v", out.Events)
	}
	if out := query("?kind=spawn"); len(out.Events) != 1 || out.Events[0].Frame != 0 || out.Events[0].Facts["endFrame"] != 100 {
		t.Fatalf("spawns = %+v", out.Events)
	}
	out := query("?kind=shot&type=HINF_BR75")
	if len(out.Events) != 2 || out.Types["shot/hinf_br75"] != 2 || out.Types["shot/hinf_bandit"] != 1 {
		t.Fatalf("br shots = %+v types %v", out.Events, out.Types)
	}
}

// TestLedgerStancesAndReloads — each stance span is a `stance` event typed by its kind, starting
// at the span's start with facts.endMs at its end; each reload is a `reload` event typed by the
// weapon in hand at its frame (the HUD corner's rule; a life with shots only puts the shot weapon in
// hand, so this one is held, not inferred).
func TestLedgerStancesAndReloads(t *testing.T) {
	ms0, ms1 := int64(330), int64(660)
	doc := &replay.ReplayDocument{
		FrameIntervalMS: 33,
		Tracks:          []replay.Track{{Slot: 1, XUID: "1000", Points: []replay.Point{{T: 0}, {T: 100}}}},
		Stances: []replay.Stance{
			{Slot: 1, Kind: "crouch", T0: 5, T1: 15},
			{Slot: 1, Kind: "slide", T0: 10, T1: 20, Ms0: &ms0, Ms1: &ms1},
		},
		Actions:      []replay.PlayerAction{{T: 30, Ms: 990, Slot: 1, Kind: "reload"}},
		Shots:        []replay.Shot{{T: 25, Slot: 1, Weapon: "0xAA"}},
		WeaponLabels: map[string]replay.WeaponLabel{"0xAA": {Key: "hinf_br75"}},
	}
	query := func(q string) ledgerResponse {
		out := buildLedger(doc, nil, 0)
		out.window(nil, nil)
		out.filter(ledgerFilterOf(httptest.NewRequest("GET", "/api/matches/x/ledger"+q, nil)))
		return out
	}
	out := query("?kind=stance&type=slide")
	if len(out.Events) != 1 || out.Types["stance/slide"] != 1 || out.Types["stance/crouch"] != 1 {
		t.Fatalf("slides = %+v types %v", out.Events, out.Types)
	}
	s := out.Events[0]
	if s.ID != "stance/1" || s.Type != "slide" || s.Frame != 10 || s.Ms != 330 || s.Facts["endMs"] != int64(660) || s.Facts["endFrame"] != 20 ||
		s.Facts["ms1"] != int64(660) || s.Actor == nil || s.Actor.XUID != "1000" {
		t.Fatalf("slide = %+v actor %+v", s, s.Actor)
	}
	if out := query("?kind=stance"); len(out.Events) != 2 {
		t.Fatalf("stances = %+v", out.Events)
	}
	out = query("?kind=reload")
	if len(out.Events) != 1 {
		t.Fatalf("reloads = %+v", out.Events)
	}
	r := out.Events[0]
	if r.ID != "action/0" || r.Ms != 990 || r.Type != "hinf_br75" || r.Weapon != "hinf_br75" || r.Facts["weaponFrom"] != "held" || r.Facts["typeInferred"] != nil || r.Actor == nil || r.Actor.XUID != "1000" {
		t.Fatalf("reload = %+v", r)
	}
	if out := query("?kind=reload&type=hinf_br75"); len(out.Events) != 1 {
		t.Fatalf("reload by weapon = %+v", out.Events)
	}
}

// A reload where the film cannot place the hand (no loadout reading, a weapon change of unknown
// emplacement since the birth) is typed by the shot rule and marked inferred, as a zoom span is.
func TestLedgerReloadShotRuleWhenHandUnknown(t *testing.T) {
	doc := &replay.ReplayDocument{
		FrameIntervalMS: 33,
		Tracks:          []replay.Track{{Slot: 10, XUID: "10", StartFrame: 0, EndFrame: 1000, Points: []replay.Point{{T: 0}, {T: 1000}}}},
		Roster:          []replay.RosterEntry{{XUID: "10", Name: "P10"}},
		WeaponChanges:   []replay.WeaponChange{{T: 50, Slot: 10, Kind: replay.WeaponTaken, W: "11111111"}},
		Actions:         []replay.PlayerAction{{T: 200, Ms: 6600, Slot: 10, Kind: "reload"}},
		Shots:           []replay.Shot{{T: 100, Slot: 10, Weapon: "0x1111111100000000"}},
		WeaponLabels:    map[string]replay.WeaponLabel{"0x1111111100000000": {Key: "hinf_vk78_commando"}},
	}
	out := buildLedger(doc, nil, 0)
	out.window(nil, nil)
	out.filter(ledgerFilterOf(httptest.NewRequest("GET", "/api/matches/x/ledger?kind=reload", nil)))
	if len(out.Events) != 1 {
		t.Fatalf("reloads = %+v", out.Events)
	}
	r := out.Events[0]
	if r.Type != "hinf_vk78_commando" || r.Facts["weaponFrom"] != "shotBefore" || r.Facts["typeInferred"] != true {
		t.Fatalf("reload = type %q facts %+v, want hinf_vk78_commando shotBefore typeInferred", r.Type, r.Facts)
	}
}
