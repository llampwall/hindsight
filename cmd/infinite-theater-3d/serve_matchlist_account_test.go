// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/build"
)

// matchlistAccountTestEntry is a stored match whose payload carries no gamertags (the
// roster names are empty, as matchFacts reads them from such a payload): the account plays
// on team 1 and lost 47 to 50.
func matchlistAccountTestEntry() matchlistEntry {
	return matchlistEntry{
		Players: []build.StatsPlayer{
			{XUID: "2533000000000002", TeamID: 0},
			{XUID: "2533000000000001", TeamID: 1},
		},
		TeamScores: [2]int{50, 47},
		Result: matchlistResultOf(map[string]any{"Players": []any{
			map[string]any{"PlayerId": "xuid(2533000000000002)", "Outcome": float64(2)},
			map[string]any{"PlayerId": "xuid(2533000000000001)", "Outcome": float64(3)},
		}}),
	}
}

// TestMatchlistAccountByXUID — with the signed-in xuid known, a roster without names
// resolves the account by its player id and fills its outcome and score.
func TestMatchlistAccountByXUID(t *testing.T) {
	e := matchlistAccountTestEntry()
	matchlistAccountOutcomes(&e, matchlistAccount{Name: "Player One", XUID: "2533000000000001"})
	if !e.AccountInMatch || e.accountXUID != "2533000000000001" {
		t.Fatalf("account not resolved by xuid: in=%v xuid=%q", e.AccountInMatch, e.accountXUID)
	}
	if got := textValue(e.AccountRow["outcome"]); got != "loss" {
		t.Fatalf("outcome = %q, want loss", got)
	}
	mine, okMine := contextNumber(e.AccountRow["score_mine"])
	theirs, okTheirs := contextNumber(e.AccountRow["score_theirs"])
	if !okMine || !okTheirs || int(mine) != 47 || int(theirs) != 50 {
		t.Fatalf("score = %v - %v, want 47 - 50", e.AccountRow["score_mine"], e.AccountRow["score_theirs"])
	}
}

// TestMatchlistAccountNotInMatch — an account whose xuid and name are not on the roster
// stays not in the match, with no outcome or score.
func TestMatchlistAccountNotInMatch(t *testing.T) {
	e := matchlistAccountTestEntry()
	matchlistAccountOutcomes(&e, matchlistAccount{Name: "Player One", XUID: "2533000000000009"})
	if e.AccountInMatch || e.accountXUID != "" || len(e.AccountRow) != 0 {
		t.Fatalf("absent account counted in the match: in=%v xuid=%q row=%v", e.AccountInMatch, e.accountXUID, e.AccountRow)
	}
	// No one signed in: never in the match, even with nameless roster players.
	matchlistAccountOutcomes(&e, matchlistAccount{})
	if e.AccountInMatch {
		t.Fatal("no account counted in the match")
	}
}

// TestMatchlistAccountNameFallback — without a known xuid, the roster name still resolves
// the account, case and spacing insensitive.
func TestMatchlistAccountNameFallback(t *testing.T) {
	e := matchlistAccountTestEntry()
	e.Players[1].Name = "Player One"
	matchlistAccountOutcomes(&e, matchlistAccount{Name: "playerone"})
	if !e.AccountInMatch || e.accountXUID != "2533000000000001" {
		t.Fatalf("account not resolved by name: in=%v xuid=%q", e.AccountInMatch, e.accountXUID)
	}
	if got := textValue(e.AccountRow["outcome"]); got != "loss" {
		t.Fatalf("outcome = %q, want loss", got)
	}
}

// TestMatchlistAccountIDBeatsName — with the account's xuid known, a roster player carrying the
// same name under another xuid is someone else: the account is not in the match.
func TestMatchlistAccountIDBeatsName(t *testing.T) {
	e := matchlistAccountTestEntry()
	e.Players[0].Name = "Player One" // the same gamertag text, the other xuid
	matchlistAccountOutcomes(&e, matchlistAccount{Name: "Player One", XUID: "2533000000000009"})
	if e.AccountInMatch || e.accountXUID != "" || len(e.AccountRow) != 0 {
		t.Fatalf("a namesake with another xuid counted as the account: in=%v xuid=%q", e.AccountInMatch, e.accountXUID)
	}
}

// TestMatchlistNegativeScore — a stored match with a negative team score sends no team scores
// and no score for the account (its outcome is not invented); a real 0 - 0 is still sent.
func TestMatchlistNegativeScore(t *testing.T) {
	e := matchlistAccountTestEntry()
	e.TeamScores = [2]int{-1, 0}
	e.Result = matchlistResultOf(map[string]any{})
	matchlistAccountOutcomes(&e, matchlistAccount{XUID: "2533000000000001"})
	if got := matchlistTeamScores(&e); got != nil {
		t.Fatalf("team scores = %v, want none", *got)
	}
	if _, ok := e.AccountRow["score_mine"]; ok {
		t.Fatalf("account score sent: %v", e.AccountRow)
	}
	if got := textValue(e.AccountRow["outcome"]); got != "" {
		t.Fatalf("outcome = %q, want none", got)
	}
	e.TeamScores = [2]int{0, 0}
	if got := matchlistTeamScores(&e); got == nil || *got != [2]int{0, 0} {
		t.Fatalf("0 - 0 not sent: %v", got)
	}
}

// TestMatchlistAccountTeamOutcome — a player line without an outcome (absent or 0) reads the
// outcome of the team the player ended on (Teams[].Outcome); the player's own outcome, a DNF
// included, wins over the team's; no outcome anywhere stays no outcome.
func TestMatchlistAccountTeamOutcome(t *testing.T) {
	players := func(own map[string]any) []any {
		return []any{map[string]any{"PlayerId": "xuid(2533000000000002)", "Outcome": float64(2)}, own}
	}
	teams := []any{
		map[string]any{"TeamId": float64(0), "Outcome": float64(2)},
		map[string]any{"TeamId": float64(1), "Outcome": float64(3)},
	}
	cases := []struct {
		name  string
		own   map[string]any
		teams []any
		want  string
	}{
		{"absent", map[string]any{"PlayerId": "xuid(2533000000000001)"}, teams, "loss"},
		{"zero", map[string]any{"PlayerId": "xuid(2533000000000001)", "Outcome": float64(0)}, teams, "loss"},
		{"own dnf", map[string]any{"PlayerId": "xuid(2533000000000001)", "Outcome": float64(4)}, teams, "dnf"},
		{"own tie", map[string]any{"PlayerId": "xuid(2533000000000001)", "Outcome": float64(1)}, teams, "tie"},
		{"no team outcome", map[string]any{"PlayerId": "xuid(2533000000000001)"}, nil, ""},
	}
	for _, tc := range cases {
		e := matchlistAccountTestEntry()
		e.Result = matchlistResultOf(map[string]any{"Players": players(tc.own), "Teams": tc.teams})
		matchlistAccountOutcomes(&e, matchlistAccount{XUID: "2533000000000001"})
		if got := textValue(e.AccountRow["outcome"]); got != tc.want {
			t.Fatalf("%s: outcome = %q, want %q", tc.name, got, tc.want)
		}
	}
	// A team tie is the game's own word too.
	e := matchlistAccountTestEntry()
	e.Result = matchlistResultOf(map[string]any{"Teams": []any{map[string]any{"TeamId": float64(1), "Outcome": float64(1)}}})
	matchlistAccountOutcomes(&e, matchlistAccount{XUID: "2533000000000001"})
	if got := textValue(e.AccountRow["outcome"]); got != "tie" {
		t.Fatalf("team tie: outcome = %q, want tie", got)
	}
}

// TestMatchlistResultTeamOutcomesRoundTrip — the team outcomes survive the on-disk cache's JSON.
func TestMatchlistResultTeamOutcomesRoundTrip(t *testing.T) {
	r := matchlistResultOf(map[string]any{"Teams": []any{map[string]any{"TeamId": float64(1), "Outcome": float64(3)}}})
	raw, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	var back matchlistResult
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	if back.TeamOutcomes[1] != 3 {
		t.Fatalf("team outcomes after the round trip = %v, want team 1: 3", back.TeamOutcomes)
	}
}

// TestMatchlistAccountIDUnderOtherName — the account's xuid on the roster under a different
// name is the account (by id).
func TestMatchlistAccountIDUnderOtherName(t *testing.T) {
	e := matchlistAccountTestEntry()
	e.Players[1].Name = "Renamed Player"
	e.Players[0].Name = "Player One"
	matchlistAccountOutcomes(&e, matchlistAccount{Name: "Player One", XUID: "xuid(2533000000000001)"})
	if !e.AccountInMatch || e.accountXUID != "2533000000000001" {
		t.Fatalf("account not resolved by xuid under another name: in=%v xuid=%q", e.AccountInMatch, e.accountXUID)
	}
}
