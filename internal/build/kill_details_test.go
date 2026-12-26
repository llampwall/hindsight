// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package build

import (
	"context"
	"fmt"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

func TestKillDetails(t *testing.T) {
	result := &decfilm.Result{BijectionDetermined: true, Kills: []decfilm.Kill{{TimeMS: 30000, Feed: decfilm.FeedTruth{Killer: "Alpha"}, Assist: decfilm.Assist{Known: true, Name: "Helper"}, KillerDamage: decfilm.DamageShare{Known: true, Pct: 75}}}}
	details := killDetails(result, []types.Death{{XUID: 1, Gamertag: "Alpha"}})
	if len(details) != 1 || details[0].Killer != "1" || details[0].AssistState != "named" || details[0].AssistGamertag != "Helper" || details[0].KillerDamagePct == nil || *details[0].KillerDamagePct != 75 {
		t.Fatalf("details: %+v", details)
	}
	result.BijectionDetermined = false
	if got := killDetails(result, nil); got != nil {
		t.Fatalf("unpublishable details: %+v", got)
	}
}

// TestKillDetailsKillfeedSprite pins the kill feed sprite of each kind of damage source
// measured on stored matches (2026-11-15): melee has no weapon key but a sprite, a fall
// (DEGAT_GLOBAL) gets the environment sprite, a collision gets splatter, a registry
// weapon gets both its key and its sprite, and an unknown tag gets nothing.
func TestKillDetailsKillfeedSprite(t *testing.T) {
	kill := func(tag uint32, category decfilm.Category) decfilm.Kill {
		k := decfilm.Kill{TimeMS: 1000, Feed: decfilm.FeedTruth{Killer: "Alpha"}}
		k.Source.Tag = tag
		k.Source.Category = category
		if tag == 0x00403594 {
			k.Source.Class = "DEGAT_GLOBAL"
		}
		return k
	}
	cases := []struct {
		name   string
		k      decfilm.Kill
		sprite string
		key    string
	}{
		{"melee (shared weme effect)", kill(0x2ff92041, decfilm.CategoryNone), "killfeed-65", ""},
		{"melee (shared weap effect)", kill(0xdaa03c35, decfilm.CategoryNone), "killfeed-65", ""},
		{"fall / environment", kill(0x00403594, decfilm.CategoryNone), "killfeed-55", ""},
		{"splatter (collision category)", kill(0x0000005f, decfilm.CategoryCollisionDamage), "killfeed-60", ""},
		{"registry weapon", kill(0x0be508f9, decfilm.CategoryNone), "killfeed-00", "hinf_br75"},
		{"unknown tag", kill(0, decfilm.CategoryNone), "", ""},
	}
	for _, tc := range cases {
		result := &decfilm.Result{BijectionDetermined: true, Kills: []decfilm.Kill{tc.k}}
		details := killDetails(result, []types.Death{{XUID: 1, Gamertag: "Alpha"}})
		if len(details) != 1 {
			t.Fatalf("%s: details %+v", tc.name, details)
		}
		if details[0].KillfeedSprite != tc.sprite || details[0].WeaponKey != tc.key {
			t.Errorf("%s: sprite %q key %q, want %q %q", tc.name, details[0].KillfeedSprite, details[0].WeaponKey, tc.sprite, tc.key)
		}
		// The raw damage tag travels with the detail, for the server to resolve it again.
		if want := map[bool]string{true: "", false: fmt.Sprintf("%08x", tc.k.Source.Tag)}[tc.k.Source.Tag == 0]; details[0].SourceTag != want {
			t.Errorf("%s: source tag %q, want %q", tc.name, details[0].SourceTag, want)
		}
	}
}

// TestWithFilmSeatsWithoutFilm: no film, the death feed alone names the killers.
func TestWithFilmSeatsWithoutFilm(t *testing.T) {
	deaths := []types.Death{{XUID: 1, Gamertag: "Alpha"}}
	if got := withFilmSeats(context.Background(), "abc", nil, deaths); len(got) != 1 || got[0].Gamertag != "Alpha" {
		t.Fatalf("%+v", got)
	}
}

// TestKillDetailsCarryTheDecoderRevision: each line names the kill decoder revision that wrote it,
// and only that revision reads as current (the server re-decodes a file written by another one).
func TestKillDetailsCarryTheDecoderRevision(t *testing.T) {
	result := &decfilm.Result{BijectionDetermined: true, Kills: []decfilm.Kill{{TimeMS: 1000, Feed: decfilm.FeedTruth{Killer: "Alpha"}}}}
	details := killDetails(result, []types.Death{{XUID: 1, Gamertag: "Alpha"}})
	if len(details) != 1 || details[0].DecoderRev != decfilm.Rev || !KillDetailsCurrent(details) {
		t.Fatalf("details %+v, want decoder_rev %q and current", details, decfilm.Rev)
	}
	for _, stale := range [][]KillDetail{nil, {{TimeMS: 1, Killer: "1", SourceTag: "da3b5ba4"}}, {{TimeMS: 1, Killer: "1", DecoderRev: "killsource-2026-11-10"}}} {
		if KillDetailsCurrent(stale) {
			t.Errorf("%+v reads as current", stale)
		}
	}
}

// TestWithFeedXUIDsNamesAKillerOnlyTheFeedCarries: 96809be1, QZPTMV joined in progress and never
// died; only the kill feed carries his xuid, and his kill keeps its line.
func TestWithFeedXUIDsNamesAKillerOnlyTheFeedCarries(t *testing.T) {
	result := &decfilm.Result{BijectionDetermined: true, FeedXUIDs: map[string]uint64{"QZPTMV": 2533000000001002},
		Kills: []decfilm.Kill{{TimeMS: 341586, Feed: decfilm.FeedTruth{Killer: "QZPTMV"}}}}
	if got := killDetails(result, []types.Death{{XUID: 1, Gamertag: "kplrodo"}}); len(got) != 0 {
		t.Fatalf("witness without value: the death feed alone names him: %+v", got)
	}
	got := killDetails(result, withFeedXUIDs(result, []types.Death{{XUID: 1, Gamertag: "kplrodo"}}))
	if len(got) != 1 || got[0].Killer != "2533000000001002" {
		t.Fatalf("details %+v, want the line credited to xuid 2533000000001002", got)
	}
	// A feed xuid that disagrees with a death makes the gamertag ambiguous, never one over the other.
	if ids, n := gamertagXUIDIndex(withFeedXUIDs(&decfilm.Result{FeedXUIDs: map[string]uint64{"Alpha": 2}}, []types.Death{{XUID: 1, Gamertag: "Alpha"}})); n != 1 || len(ids) != 0 {
		t.Errorf("index %v ambiguous %d, want Alpha ambiguous", ids, n)
	}
}
