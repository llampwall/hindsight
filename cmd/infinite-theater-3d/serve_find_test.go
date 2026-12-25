// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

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

// findGet asks the handler and decodes its answer.
func findGet(t *testing.T, h serverHandlers, q string) findResponse {
	t.Helper()
	rec := httptest.NewRecorder()
	h.handleFind(rec, httptest.NewRequest("GET", "/api/find"+q, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("%s: HTTP %d %s", q, rec.Code, rec.Body.String())
	}
	var out findResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	return out
}

// TestFindOneIDBuildsOneSummary — with several copied matches and no summary cached, a find that
// names one id derives that match's summary alone, and its row still carries the whole summary.
func TestFindOneIDBuildsOneSummary(t *testing.T) {
	root := newFakeStore(t)
	for _, id := range []string{"c0c1", "c0c2", "c0c3"} {
		findFixture(t, root, id, "Live Fire", []string{"hinf_br75"})
	}
	var mu sync.Mutex
	var built []string
	findSummaryBuilt = func(id string) { mu.Lock(); built = append(built, id); mu.Unlock() }
	t.Cleanup(func() { findSummaryBuilt = nil })

	h := serverHandlers{root: root}
	out := findGet(t, h, "?id=C0C2&limit=1")
	if len(out.Matches) != 1 || out.Matches[0].MatchID != "c0c2" || out.Matches[0].Summary == nil || len(out.Matches[0].Summary.Players) != 8 {
		t.Fatalf("by id = %+v", out)
	}
	if out.Scanned != 1 {
		t.Fatalf("scanned %d matches, want 1", out.Scanned)
	}
	mu.Lock()
	got := slices.Clone(built)
	mu.Unlock()
	if len(got) != 1 || got[0] != "c0c2" {
		t.Fatalf("summaries built = %v, want [c0c2]", got)
	}
	// Asked again, the cached summary answers: nothing is built.
	findGet(t, h, "?id=c0c2&limit=1")
	// A name that is no copied match answers none, and builds nothing.
	if out := findGet(t, h, "?id=ffff9&limit=1"); len(out.Matches) != 0 {
		t.Fatalf("unknown id = %+v", out)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(built) != 1 {
		t.Fatalf("summaries built after repeat and unknown = %v, want [c0c2]", built)
	}
}

// TestFindOneIDNotBehindFullFind — while a find over every match is stuck deriving another
// match's summary, a find that names one id still answers.
func TestFindOneIDNotBehindFullFind(t *testing.T) {
	root := newFakeStore(t)
	findFixture(t, root, "d0d1", "Live Fire", []string{"hinf_br75"})
	findFixture(t, root, "d0d2", "Recharge", []string{"hinf_bandit"})
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	findSummaryBuilt = func(id string) {
		if id == "d0d2" {
			once.Do(func() { close(entered) })
			<-release
		}
	}
	h := serverHandlers{root: root}
	fullDone := make(chan struct{})
	go func() {
		defer close(fullDone)
		rec := httptest.NewRecorder()
		h.handleFind(rec, httptest.NewRequest("GET", "/api/find?limit=500", nil))
	}()
	t.Cleanup(func() {
		close(release)
		<-fullDone
		findSummaryBuilt = nil
	})
	select { // the full find now holds d0d2's summary build
	case <-entered:
	case <-fullDone:
		t.Fatal("the full find answered without deriving d0d2's summary")
	}

	answered := make(chan findResponse, 1)
	go func() {
		rec := httptest.NewRecorder()
		h.handleFind(rec, httptest.NewRequest("GET", "/api/find?id=d0d1&limit=1", nil))
		var out findResponse
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		answered <- out
	}()
	select {
	case out := <-answered:
		if len(out.Matches) != 1 || out.Matches[0].MatchID != "d0d1" || out.Matches[0].Summary == nil {
			t.Fatalf("by id while a full find runs = %+v", out)
		}
	case <-time.After(30 * time.Second): // a bound on a hang, not a wait the answer needs
		t.Fatal("the one-id find waited behind the full find")
	}
}

// TestFindOneIDNotBehindStoreListing — while a full find is held inside the store listing (the
// find's one path into the index's locks and index.lock: a repair, a commit waiting on the lock
// file), a find that names one id answers, and the named find never lists the store.
func TestFindOneIDNotBehindStoreListing(t *testing.T) {
	root := newFakeStore(t)
	findFixture(t, root, "e0e1", "Live Fire", []string{"hinf_br75"})
	findFixture(t, root, "e0e2", "Recharge", []string{"hinf_bandit"})
	entered, release := make(chan struct{}), make(chan struct{})
	var mu sync.Mutex
	listings := 0
	findListStore = func(r *store.Root) ([]store.Match, store.IndexProgress, error) {
		mu.Lock()
		listings++
		first := listings == 1
		mu.Unlock()
		if first {
			close(entered)
			<-release
		}
		return r.ListMatchesNow()
	}
	h := serverHandlers{root: root}
	fullDone := make(chan struct{})
	go func() {
		defer close(fullDone)
		rec := httptest.NewRecorder()
		h.handleFind(rec, httptest.NewRequest("GET", "/api/find?limit=500", nil))
	}()
	t.Cleanup(func() {
		close(release)
		<-fullDone
		findListStore = (*store.Root).ListMatchesNow
	})
	select { // the full find now holds the store listing
	case <-entered:
	case <-fullDone:
		t.Fatal("the full find answered without listing the store")
	}

	answered := make(chan findResponse, 1)
	go func() {
		rec := httptest.NewRecorder()
		h.handleFind(rec, httptest.NewRequest("GET", "/api/find?id=e0e1&limit=1", nil))
		var out findResponse
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		answered <- out
	}()
	select {
	case out := <-answered:
		if len(out.Matches) != 1 || out.Matches[0].MatchID != "e0e1" || out.Matches[0].Summary == nil {
			t.Fatalf("by id while the listing is held = %+v", out)
		}
	case <-time.After(30 * time.Second): // a bound on a hang, not a wait the answer needs
		t.Fatal("the one-id find waited behind the store listing")
	}
	mu.Lock()
	defer mu.Unlock()
	if listings != 1 {
		t.Fatalf("store listings = %d, want 1 (the full find's alone)", listings)
	}
}

// TestFindIDWithoutDashes — a uuid named without its dashes, or in upper case, finds the dashed
// folder, as the folded id filter always did.
func TestFindIDWithoutDashes(t *testing.T) {
	root := newFakeStore(t)
	const id = "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9"
	findFixture(t, root, id, "Live Fire", []string{"hinf_br75"})
	findFixture(t, root, "f0f2", "Recharge", []string{"hinf_bandit"})
	h := serverHandlers{root: root}
	for _, q := range []string{id, "0a1b2c3d4e5f60718293a4b5c6d7e8f9", "0A1B2C3D4E5F60718293A4B5C6D7E8F9", "0A1B2C3D-4E5F-6071-8293-A4B5C6D7E8F9"} {
		out := findGet(t, h, "?id="+q+"&limit=1")
		if len(out.Matches) != 1 || out.Matches[0].MatchID != id || out.Matches[0].Summary == nil {
			t.Fatalf("id=%s: %+v", q, out)
		}
	}
}
