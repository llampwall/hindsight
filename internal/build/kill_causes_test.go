// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package build

import (
	"encoding/json"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

func causeKill(timeMS int, killer, victim string, category decfilm.Category) decfilm.Kill {
	k := decfilm.Kill{TimeMS: timeMS, Feed: decfilm.FeedTruth{Killer: killer}, Victim: victim}
	k.Source.Class = "weapon"
	k.Source.Category = category
	return k
}

func causesFixture() (*decfilm.Result, []types.Death, replay.ReplayDocument) {
	res := &decfilm.Result{BijectionDetermined: true, Kills: []decfilm.Kill{
		causeKill(30000, "Alpha", "Bravo", decfilm.CategoryHeadshot),
		causeKill(31000, "Alpha", "", decfilm.CategoryNone),
		causeKill(32000, "Ghost", "Bravo", decfilm.CategoryNone),        // killer named nowhere
		causeKill(33000, "Bravo", "Alpha", decfilm.CategorySilentMelee), // human victim
		causeKill(34000, "Twin", "Alpha", decfilm.CategoryNone),         // a name two xuids share
		causeKill(35000, "Rex", "Alpha", decfilm.CategoryNone),          // a bot killer
		causeKill(36000, "Alpha", "Rex", decfilm.CategoryNone),          // a bot victim
	}}
	grow(&res.Roster.Bots)
	res.Roster.Bots[0].Slot, res.Roster.Bots[0].BotID, res.Roster.Bots[0].Name = 2, 5, "Rex"
	deaths := []types.Death{
		{XUID: 1, Gamertag: "Alpha"}, {XUID: 2, Gamertag: "Bravo"},
		{XUID: 3, Gamertag: "Twin"}, {XUID: 4, Gamertag: "Twin"},
	}
	doc := replay.ReplayDocument{Roster: []replay.RosterEntry{
		{XUID: "1", Name: "Alpha"}, {XUID: "2", Name: "Bravo"},
		{XUID: "3", Name: "Twin"}, {XUID: "4", Name: "Twin"},
		{Name: "Alpha [bot]", Bot: true}, // a bot has no xuid and never enters the index
	}}
	return res, deaths, doc
}

// TestKillCausesOfDocumentMatchesTheBuild: the causes resolved through the document's roster
// are the causes killRefs publishes through the film's death feed, field for field and in the
// same order (the decoder's Source, which the host's type lacks, aside).
func TestKillCausesOfDocumentMatchesTheBuild(t *testing.T) {
	res, deaths, doc := causesFixture()
	_, _, published := killRefs(res, deaths)
	if len(published) < 5 {
		t.Fatalf("the reference resolved %d causes: the fixture proves nothing", len(published))
	}
	want := make([]KillCause, len(published))
	for i, c := range published {
		want[i] = KillCause{FeedMs: c.FeedMs, Killer: c.Killer, Victim: c.Victim, Class: c.Class, Category: c.Category}
	}
	got := KillCausesOfDocument(res, doc)
	wantJSON, _ := json.Marshal(want)
	gotJSON, _ := json.Marshal(got)
	if string(gotJSON) != string(wantJSON) {
		t.Fatalf("causes from the document = %s, from the build = %s", gotJSON, wantJSON)
	}
}

// TestKillCausesOfDocumentWithoutPublishableDecode: no killsource decode, or the gate closed,
// gives no cause.
func TestKillCausesOfDocumentWithoutPublishableDecode(t *testing.T) {
	doc := replay.ReplayDocument{Roster: []replay.RosterEntry{{XUID: "1", Name: "Alpha"}}}
	if got := KillCausesOfDocument(nil, doc); got != nil {
		t.Fatalf("nil pass: %+v", got)
	}
	res := &decfilm.Result{Kills: []decfilm.Kill{causeKill(1, "Alpha", "", decfilm.CategoryNone)}}
	if got := KillCausesOfDocument(res, doc); got != nil {
		t.Fatalf("gate closed: %+v", got)
	}
}
