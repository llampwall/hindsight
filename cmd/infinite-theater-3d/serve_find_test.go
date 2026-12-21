// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// findFixture writes one copied match's small files: a roster of 8 (team 0 and 1, gamertags
// "<id>-p<n>") and the kill weapons (kill-details.json).
func findFixture(t *testing.T, root *store.Root, id, mapName string, weapons []string) {
	t.Helper()
	m := store.Match{MatchID: id, MapName: mapName, MapAssetID: "mapasset", DurationMS: 600000, ImportedAt: "2026-01-01T00:00:00Z"}
	for i := 0; i < 8; i++ {
		m.Players = append(m.Players, store.Player{Name: id + "-p" + strconv.Itoa(i), XUID: strconv.Itoa(1000 + i), TeamID: i % 2})
	}
	if err := root.SaveMatchMeta(id, m); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root.MatchesDir(), id)
	write := func(name string, v any) {
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), raw, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("stats.json", map[string]any{"gameVariantName": "Arena:Slayer"})
	write("stats-full.json", map[string]any{"MatchInfo": map[string]any{"StartTime": "2026-01-0" + id[len(id)-1:] + "T00:00:00Z", "Playlist": map[string]any{"PublicName": "Quick Play"}}})
	var kills []map[string]any
	for _, w := range weapons {
		kills = append(kills, map[string]any{"weapon_key": w, "weapon_label": map[string]string{"hinf_br75": "BR75", "hinf_bandit": "Bandit Evo / M392 Bandit"}[w]})
	}
	write("kill-details.json", kills)
	write("events.json", []map[string]any{{"XUID": 1000, "EventType": "kill", "TypeHint": 50, "TimeMS": 1000}})
}

// TestFindAcrossMatches — one arena match with a BR kill, one without: the player and weapon
// filters find only the first and say what matched.
func TestFindAcrossMatches(t *testing.T) {
	root := newFakeStore(t)
	findFixture(t, root, "aaa1", "Live Fire", []string{"hinf_br75", "hinf_bandit", "hinf_bandit"})
	findFixture(t, root, "bbb2", "Recharge", []string{"hinf_bandit"})
	all, err := root.ListMatches()
	if err != nil {
		t.Fatal(err)
	}
	var ms []store.Match // the fake store holds a match of its own: keep the two written here
	for _, m := range all {
		if m.MatchID == "aaa1" || m.MatchID == "bbb2" {
			ms = append(ms, m)
		}
	}
	if len(ms) != 2 {
		t.Fatalf("list: %d of %d", len(ms), len(all))
	}
	query := func(q string) findResponse {
		f, err := findQueryOf(httptest.NewRequest("GET", "/api/find"+q, nil))
		if err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return findAnswer(root, ms, f)
	}
	out := query("?player=aaa1-p3&weapon=br&arena")
	if out.Scanned != 2 || len(out.Matches) != 1 || out.Matches[0].MatchID != "aaa1" {
		t.Fatalf("player + br = %+v", out)
	}
	got := out.Matches[0].Matched
	if len(got.Players) != 1 || got.Players[0].Gamertag != "aaa1-p3" || len(got.Weapons) != 1 || got.Weapons[0].Key != "hinf_br75" || got.Weapons[0].Kills != 1 || got.Format != "arena" {
		t.Fatalf("matched = %+v", got)
	}
	// A player filter is a substring of the gamertag, or a whole xuid.
	if out := query("?player=BBB2"); len(out.Matches) != 1 || out.Matches[0].MatchID != "bbb2" || len(out.Matches[0].Matched.Players) != 8 {
		t.Fatalf("bbb2 players = %+v", out.Matches)
	}
	if out := query("?player=1003"); len(out.Matches) != 2 || len(out.Matches[0].Matched.Players) != 1 {
		t.Fatalf("xuid = %+v", out.Matches)
	}
	// A comma list means any; case does not matter; newest first.
	if out := query("?map=RECHARGE,live%20fire"); len(out.Matches) != 2 || out.Matches[0].MatchID != "bbb2" {
		t.Fatalf("two maps, newest first = %+v", out.Matches)
	}
	if out := query("?mode=slayer&weapon=bandit"); len(out.Matches) != 2 {
		t.Fatalf("slayer + bandit = %+v", out.Matches)
	}
	if out := query("?arena=btb"); len(out.Matches) != 0 {
		t.Fatalf("btb = %+v", out.Matches)
	}
	// By id, the row carries the whole summary (the roster move reads it).
	if out := query("?id=AAA1"); len(out.Matches) != 1 || out.Matches[0].Summary == nil || len(out.Matches[0].Summary.Players) != 8 {
		t.Fatalf("by id = %+v", out.Matches)
	}
	// A ledger kind is named, not silently empty.
	if out := query("?kind=jump"); len(out.Matches) != 0 || len(out.Notes) != 1 {
		t.Fatalf("kind=jump = %+v", out)
	}

	// The summary is cached by its files' key: a changed file is read again.
	before := findIndex.summary(root, "aaa1")
	if err := os.WriteFile(filepath.Join(root.MatchesDir(), "aaa1", "kill-details.json"), []byte(`[{"weapon_key":"hinf_s7_sniper","weapon_label":"S7 Sniper"}]`), 0o644); err != nil {
		t.Fatal(err)
	}
	after := findIndex.summary(root, "aaa1")
	if len(before.Weapons) != 2 || len(after.Weapons) != 1 || after.Weapons[0].Key != "hinf_s7_sniper" {
		t.Fatalf("cache: before %+v after %+v", before.Weapons, after.Weapons)
	}
}
