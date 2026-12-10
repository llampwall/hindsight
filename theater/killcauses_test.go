// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package theater

import (
	"encoding/json"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// TestKillCausesKeyIsFlat: the causes of a decode resolve through the roster, and marshal with
// the keys a host's own document type reads.
func TestKillCausesKeyIsFlat(t *testing.T) {
	k := decfilm.Kill{TimeMS: 5000, Feed: decfilm.FeedTruth{Killer: "Alpha"}, Victim: "Bravo"}
	k.Source.Class = "melee"
	k.Source.Category = decfilm.CategorySilentMelee
	res := &decfilm.Result{BijectionDetermined: true, Kills: []decfilm.Kill{k}}
	doc := replay.ReplayDocument{Roster: []replay.RosterEntry{{XUID: "11", Name: "Alpha"}, {XUID: "22", Name: "Bravo"}}}
	got := KillCauses(res, doc)
	raw, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	const want = `[{"feedMs":5000,"killer":"11","victim":"22","class":"melee","category":"SilentMelee"}]`
	if string(raw) != want {
		t.Fatalf("causes = %s, want %s", raw, want)
	}
	if KillCauses(nil, doc) != nil {
		t.Fatal("no decode must give no cause")
	}
}
