// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// The Go port of the hand (serve_ledger_hand.go) gives the web's weaponInHand on the shared fixture
// testdata/hand_rule.json, which web weaponInHand.fixture.test.ts reads too: a change to either
// rule fails a test.
func TestHandRuleMatchesWebFixture(t *testing.T) {
	raw, err := os.ReadFile("testdata/hand_rule.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Doc    replay.ReplayDocument `json:"doc"`
		Expect []struct {
			Name       string  `json:"name"`
			Slot       uint32  `json:"slot"`
			Frame      float64 `json:"frame"`
			ID         *string `json:"id"`
			WeaponSlot int     `json:"weaponSlot"`
		} `json:"expect"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Expect) == 0 {
		t.Fatal("empty fixture")
	}
	_, hand := newHandReaders(&f.Doc)
	for _, e := range f.Expect {
		id, ws, ok := hand.weaponInHand(e.Slot, e.Frame)
		if e.ID == nil {
			if ok {
				t.Errorf("%s: hand %s (%d), want none", e.Name, id, ws)
			}
			continue
		}
		if !ok || id != *e.ID || ws != e.WeaponSlot {
			t.Errorf("%s: hand %q (%d, ok %v), want %q (%d)", e.Name, id, ws, ok, *e.ID, e.WeaponSlot)
		}
	}
}
