// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// TestMatchlistLargeStoreFillsInBackground — a store with more matches than one request reads
// answers its list at once and reads their details in the background; the details route says how
// far that is, and the list asked for after it carries every one.
func TestMatchlistLargeStoreFillsInBackground(t *testing.T) {
	root := newFakeStore(t)
	const n = matchlistInlineDerive + 10
	for i := range n {
		id := fmt.Sprintf("a%03d", i)
		writeListMatchFiles(t, root, id, store.Match{MatchID: id, MapName: "Test Map", MapModule: "moda", ImportedAt: "2026-01-01T00:00:00Z"})
	}
	h := newTestHandlers(root, nil)
	// The store reads its new folders first, and says so (202) until it has.
	for deadline := time.Now().Add(20 * time.Second); get(t, h, "/api/matches", nil).Code == http.StatusAccepted && time.Now().Before(deadline); {
		time.Sleep(5 * time.Millisecond)
	}
	if rows := listSummaryRows(t, h); len(rows) != n+1 {
		t.Fatalf("first answer has %d rows, want %d", len(rows), n+1)
	}
	details := func() (p store.IndexProgress) {
		rec := get(t, h, "/api/matches/details", nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("details: status %d, body %s", rec.Code, rec.Body.String())
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		return p
	}
	p := details()
	for deadline := time.Now().Add(20 * time.Second); p.Running && time.Now().Before(deadline); p = details() {
		time.Sleep(5 * time.Millisecond)
	}
	if p.Running || p.Done != p.Total || p.Total < n {
		t.Fatalf("background pass: %+v, want %d or more done", p, n)
	}
	for _, row := range listSummaryRows(t, h) {
		if row["matchId"] != "abc" && row["modeName"] != "Slayer" {
			t.Fatalf("row without its details after the pass: %v", row)
		}
	}
	if again := details(); again != p {
		t.Fatalf("the list after the pass started another: %+v, was %+v", again, p)
	}
}

// TestMatchlistRowsDuringAPass — while a background pass runs, a match it has yet to read is
// listed without details and its files are left to the pass; one stored since is read at once.
func TestMatchlistRowsDuringAPass(t *testing.T) {
	root := newFakeStore(t)
	const waiting, stored = "a1", "b1"
	for _, id := range []string{waiting, stored} {
		writeListMatchFiles(t, root, id, store.Match{MatchID: id, MapName: "Test Map", MapModule: "moda"})
	}
	if _, err := root.ListMatches(); err != nil {
		t.Fatal(err)
	}
	c := newMatchlistCache()
	c.filling, c.pass = store.IndexProgress{Running: true, Total: 1}, map[string]bool{waiting: true}
	got := map[string]string{}
	for _, row := range matchlistEnriched(root, []store.Match{{MatchID: waiting}, {MatchID: stored}}, matchlistAccount{}, c) {
		got[row.MatchID] = row.ModeName
	}
	if got[waiting] != "" || got[stored] != "Slayer" {
		t.Fatalf("modes during a pass: %v", got)
	}
}

// TestMatchlistResultKeepsRounds — what is kept of the payload gives an account the same score
// and outcome as the payload itself.
func TestMatchlistResultKeepsRounds(t *testing.T) {
	var payload map[string]any
	if err := json.Unmarshal([]byte(`{
	  "Players": [{"PlayerId": "xuid(1)", "Outcome": 2}, {"PlayerId": "xuid(2)", "Outcome": 3}, {"PlayerId": "xuid(3)"}],
	  "Teams": [
	    {"TeamId": 0, "Stats": {"CoreStats": {"RoundsWon": 3, "RoundsLost": 1, "RoundsTied": 0}}},
	    {"TeamId": 1, "Stats": {"CoreStats": {"RoundsWon": 1, "RoundsLost": 3}}}
	  ]
	}`), &payload); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(matchlistResultOf(payload))
	if err != nil {
		t.Fatal(err)
	}
	var kept matchlistResult
	if err := json.Unmarshal(raw, &kept); err != nil {
		t.Fatal(err)
	}
	for _, xuid := range []string{"1", "2", "3"} {
		want, got := contextJSON{}, contextJSON{}
		contextOutcome(want, payload, xuid)
		contextOutcome(got, kept.payload(), xuid)
		if fmt.Sprint(want) != fmt.Sprint(got) {
			t.Errorf("xuid %s: outcome %v, want %v", xuid, got, want)
		}
	}
	if kept.Rounds[0] != [3]int{3, 1, 0} || kept.Rounds[1] != [3]int{1, 3, 0} {
		t.Errorf("rounds = %v", kept.Rounds)
	}
}
