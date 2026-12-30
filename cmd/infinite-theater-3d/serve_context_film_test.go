// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestContextFilmEvents(t *testing.T) {
	root := newFakeStore(t)
	raw := `[{"XUID":1,"Gamertag":"A","EventType":"death","TimeMS":22000},{"XUID":1,"Gamertag":"A","EventType":"kill","TimeMS":21000},{"XUID":1,"Gamertag":"A","EventType":"medal","TimeMS":23000},{"XUID":1,"Gamertag":"A","EventType":"mode","TimeMS":24000},{"XUID":1,"EventType":"kill","TimeMS":1000}]`
	if err := root.WriteFile(variantPath(root, "abc", "events.json"), []byte(raw)); err != nil {
		t.Fatal(err)
	}
	stats, err := os.ReadFile(filepath.Join("testdata", "context", "stats-full.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(variantPath(root, "abc", "stats-full.json"), stats); err != nil {
		t.Fatal(err)
	}
	rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Events []struct {
			Type     string `json:"event_type"`
			Time     int    `json:"event_time_ms"`
			BeforeT0 bool   `json:"before_t0"`
		} `json:"highlight_events"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	// Every event of the film is served: the kill the film dates before T0 keeps its negative
	// match time and says so (docs/EVENT-DROPS.md, C1).
	if len(got.Events) != 5 || got.Events[0].Type != "kill" || got.Events[0].Time != -19000 || !got.Events[0].BeforeT0 {
		t.Fatalf("events: %s", rec.Body.String())
	}
	for i, want := range []string{"kill", "death", "medal", "mode"} {
		if e := got.Events[i+1]; e.Type != want || e.Time != (i+1)*1000 || e.BeforeT0 {
			t.Fatalf("events: %+v", got.Events)
		}
	}
}

// TestContextFilmEventsKeepEveryKillAndMedal is the guard for kills and medals: what the film's
// highlight chunk holds is what the context serves. The facts are 7d798138's kill at film time
// 352922 ms, which the killsource decode missed (no kill cause): the victim's death highlight at the
// same instant names him. A medal code the name table lacks is served under a name that says so.
func TestContextFilmEventsKeepEveryKillAndMedal(t *testing.T) {
	root := newFakeStore(t)
	const killer, victim, other = "2535000000001017", "2533000000001003", "2535000000001004"
	raw := `[` +
		`{"XUID":` + killer + `,"EventType":"kill","TypeHint":50,"TimeMS":360267},` +
		`{"XUID":` + victim + `,"EventType":"death","TypeHint":20,"TimeMS":360267},` +
		`{"XUID":` + killer + `,"EventType":"kill","TypeHint":50,"TimeMS":370000},` +
		`{"XUID":` + other + `,"EventType":"kill","TypeHint":50,"TimeMS":380000},` +
		`{"XUID":` + killer + `,"EventType":"medal","TypeHint":50,"IsMedal":true,"TimeMS":360267,"MedalType":98},` +
		`{"XUID":` + killer + `,"EventType":"medal","TypeHint":50,"IsMedal":true,"TimeMS":360267,"MedalType":250},` +
		`{"XUID":` + other + `,"EventType":"mode","TypeHint":10,"TimeMS":390000,"MedalType":2}]`
	if err := root.WriteFile(variantPath(root, "abc", "events.json"), []byte(raw)); err != nil {
		t.Fatal(err)
	}
	// The document's kill causes: the 370000 kill is joined with a bot victim (no xuid); the
	// 360267 and 380000 kills have no cause.
	path, _ := root.MatchReplayPath("abc")
	doc := `{"t0FilmMs":29983,"killCauses":[{"feedMs":370000,"killer":"` + killer + `","class":"weapon"}]}`
	if err := root.WriteFile(path, gzipJSON(t, []byte(doc))); err != nil {
		t.Fatal(err)
	}
	rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Events []map[string]any `json:"highlight_events"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	count := map[string]int{}
	for _, e := range got.Events {
		count[e["event_type"].(string)]++
	}
	if count["kill"] != 3 || count["death"] != 1 || count["medal"] != 2 || count["mode"] != 1 {
		t.Fatalf("served %v, want every film event: %s", count, rec.Body.String())
	}
	for _, e := range got.Events {
		ms := int(e["event_time_ms"].(float64)) + 29983
		switch {
		case e["event_type"] == "kill" && ms == 360267:
			if e["victim_xuid"] != victim || e["victim_source"] != "death_event" {
				t.Fatalf("kill without cause: %v", e)
			}
		case e["event_type"] == "kill" && ms == 370000:
			if e["victim_bot"] != true || e["victim_xuid"] != nil {
				t.Fatalf("kill of a bot: %v", e)
			}
		case e["event_type"] == "kill" && ms == 380000:
			if e["victim_unread"] != true {
				t.Fatalf("kill with no victim anywhere: %v", e)
			}
		case e["event_type"] == "medal" && e["medal_name"] != "Stick":
			if e["medal_name"] != "Medal 50/250" || e["medal_unknown"] != true {
				t.Fatalf("unknown medal: %v", e)
			}
		case e["event_type"] == "mode":
			if e["mode_code"] != float64(2) {
				t.Fatalf("mode event: %v", e)
			}
		}
	}
}

// TestContextFeedCreditedKills: kill causes that carry only the feed's credit ("feed", "feed+damage") leave the
// film's own kill list in place, even when no kill of the film has another cause. A row that names no victim
// takes the one of the death at that instant, else says it was not read; never a bot.
func TestContextFeedCreditedKills(t *testing.T) {
	root := newFakeStore(t)
	const killer, victim = "2535000000001017", "2533000000001003"
	raw := `[` +
		`{"XUID":` + killer + `,"EventType":"kill","TypeHint":50,"TimeMS":360000},` +
		`{"XUID":` + victim + `,"EventType":"death","TypeHint":20,"TimeMS":360000},` +
		`{"XUID":` + killer + `,"EventType":"kill","TypeHint":50,"TimeMS":370000},` +
		`{"XUID":` + killer + `,"EventType":"kill","TypeHint":50,"TimeMS":380000}]`
	if err := root.WriteFile(variantPath(root, "abc", "events.json"), []byte(raw)); err != nil {
		t.Fatal(err)
	}
	path, _ := root.MatchReplayPath("abc")
	doc := `{"t0FilmMs":0,"killCauses":[` +
		`{"feedMs":360000,"killer":"` + killer + `","class":"unknown","source":"feed"},` +
		`{"feedMs":370000,"killer":"` + killer + `","class":"unknown","source":"feed"}]}`
	if err := root.WriteFile(path, gzipJSON(t, []byte(doc))); err != nil {
		t.Fatal(err)
	}
	rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context", nil)
	var got struct {
		Events []map[string]any `json:"highlight_events"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("%d %v %s", rec.Code, err, rec.Body.String())
	}
	kills := map[int]map[string]any{}
	for _, e := range got.Events {
		if e["event_type"] == "kill" {
			kills[int(e["event_time_ms"].(float64))] = e
		}
		if e["kill_source"] != nil || e["victim_bot"] != nil {
			t.Fatalf("a kill the feed credits: %v", e)
		}
	}
	if len(kills) != 3 {
		t.Fatalf("%d kills, want the film's 3: %s", len(kills), rec.Body.String())
	}
	if e := kills[360000]; e["victim_xuid"] != victim || e["victim_source"] != "death_event" || e["victim_unread"] != nil {
		t.Fatalf("victim named by the death: %v", e)
	}
	if e := kills[370000]; e["victim_unread"] != true || e["victim_xuid"] != nil {
		t.Fatalf("no victim anywhere: %v", e)
	}
}

func TestContextFilmT0OverridesStats(t *testing.T) {
	root := newFakeStore(t)
	path, _ := root.MatchReplayPath("abc")
	if err := root.WriteFile(path, gzipJSON(t, []byte(`{"t0FilmMs":15000}`))); err != nil {
		t.Fatal(err)
	}
	raw := `[{"XUID":1,"EventType":"kill","TimeMS":21000}]`
	if err := root.WriteFile(variantPath(root, "abc", "events.json"), []byte(raw)); err != nil {
		t.Fatal(err)
	}
	rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context", nil)
	var got struct {
		Header struct {
			T0 int `json:"t0_ms"`
		} `json:"header"`
		Events []struct {
			Time int `json:"event_time_ms"`
		} `json:"highlight_events"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if rec.Code != http.StatusOK || got.Header.T0 != 15000 || len(got.Events) != 1 || got.Events[0].Time != 6000 {
		t.Fatalf("context: %s", rec.Body.String())
	}
}

// TestCountedKillsReplaceTheHighlightKills: on an imported film the document's counted kills (every one
// with a kill_source) are the kill list; the highlights' own kills go, their deaths and medals stay.
func TestCountedKillsReplaceTheHighlightKills(t *testing.T) {
	events := []contextJSON{
		{"event_type": "kill", "event_time_ms": int64(5000), "actor_xuid": "1"},
		{"event_type": "death", "event_time_ms": int64(6000), "actor_xuid": "1"},
		{"event_type": "medal", "event_time_ms": int64(1000), "actor_xuid": "1"},
	}
	kills := []contextJSON{
		{"event_type": "kill", "event_time_ms": int64(5900), "actor_xuid": "bid(2.0)", "kill_source": "statborg"},
		{"event_type": "kill", "event_time_ms": int64(4900), "actor_xuid": "1", "kill_source": "statborg+damage"},
	}
	if !countedKills(kills) {
		t.Fatal("kills with a kill_source are counted")
	}
	if countedKills(append(kills, contextJSON{"event_type": "kill", "event_time_ms": int64(1)})) || countedKills(nil) {
		t.Fatal("a feed kill (no kill_source) or no kill at all is not a counted list")
	}
	got := withCountedKills(events, kills)
	var order []string
	for _, e := range got {
		order = append(order, textValue(e["event_type"])+"@"+textValue(e["actor_xuid"]))
	}
	want := []string{"medal@1", "kill@1", "kill@bid(2.0)", "death@1"}
	if len(order) != len(want) {
		t.Fatalf("events %v, want %v", order, want)
	}
	for i := range want {
		if order[i] != want[i] {
			t.Fatalf("events %v, want %v", order, want)
		}
	}
}
