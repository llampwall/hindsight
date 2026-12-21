// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"net/http/httptest"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// TestLedgerJumpsAndShotsByWeapon — the document's jump actions are ledger events of kind jump
// (reloads stay out), and the shots' weapons are listed in `types` as shot/<weapon> and filter
// with type=<weapon>.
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
	if out := query("?kind=spawn"); len(out.Events) != 1 || out.Events[0].Frame != 0 || out.Events[0].Facts["endFrame"] != 100 {
		t.Fatalf("spawns = %+v", out.Events)
	}
	out := query("?kind=shot&type=HINF_BR75")
	if len(out.Events) != 2 || out.Types["shot/hinf_br75"] != 2 || out.Types["shot/hinf_bandit"] != 1 {
		t.Fatalf("br shots = %+v types %v", out.Events, out.Types)
	}
}
