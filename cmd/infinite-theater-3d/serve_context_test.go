// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

func TestContextRoute(t *testing.T) {
	for _, full := range []bool{false, true} {
		t.Run(map[bool]string{false: "reduced", true: "full"}[full], func(t *testing.T) {
			root := newFakeStore(t)
			names := []string{"stats.json"}
			if full {
				names = append(names, "stats-full.json")
			}
			for _, name := range names {
				data, err := os.ReadFile(filepath.Join("testdata", "context", name))
				if err != nil {
					t.Fatal(err)
				}
				if err = root.WriteFile(variantPath(root, "abc", name), data); err != nil {
					t.Fatal(err)
				}
			}
			rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context?xuid=1", nil)
			if rec.Code != http.StatusOK {
				t.Fatalf("%d %s", rec.Code, rec.Body.String())
			}
			var got struct {
				Header     map[string]any   `json:"header"`
				Scoreboard []map[string]any `json:"scoreboard"`
				Media      struct {
					Items []any `json:"media_items"`
				} `json:"media"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if len(got.Scoreboard) != 2 || got.Scoreboard[0]["is_me"] != true || got.Scoreboard[0]["kills"] != float64(5) || got.Media.Items == nil {
				t.Fatalf("unexpected context: %s", rec.Body.String())
			}
			if full && (got.Header["t0_ms"] != float64(20000) || got.Header["playable_duration_seconds"] != float64(580) || got.Scoreboard[0]["damage_dealt"] != float64(1234)) {
				t.Fatalf("missing full stats: %s", rec.Body.String())
			}
		})
	}
	rec := get(t, newTestHandlers(newFakeStore(t), nil), "/api/matches/fff0000/context", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing match: %d %s", rec.Code, rec.Body.String())
	}
}

func TestContextScoreRounds(t *testing.T) {
	stats := build.Stats{GameVariantName: "Ranked:Oddball", DeclaredMode: decfilm.ModeOddball, TeamScores: &[2]int{200, 185}, Players: []build.StatsPlayer{{XUID: "1", TeamID: 1}}}
	payload := map[string]any{"Teams": []any{map[string]any{"TeamId": float64(0), "Stats": map[string]any{"CoreStats": map[string]any{"RoundsWon": float64(1), "RoundsLost": float64(2)}}}, map[string]any{"TeamId": float64(1), "Stats": map[string]any{"CoreStats": map[string]any{"RoundsWon": float64(2), "RoundsLost": float64(1)}}}}}
	header := contextJSON{}
	contextScore(header, stats, payload, "1")
	if header["score_label"] != "2 - 1" || header["score_points_label"] != "185 - 200" || header["score_kind"] != "rounds" {
		t.Fatalf("score: %v", header)
	}
}

// TestContextScoreRoundsFresh pins the fresh reading: the stats file carries the per-team
// RoundsWon (the builder now records it from the payload Teams), and the score is read in
// those rounds, not in the cumulative points (which would crown the wrong team).
func TestContextScoreRoundsFresh(t *testing.T) {
	rounds := [2][3]int{{3, 0, 0}, {1, 0, 0}}
	stats := build.Stats{GameVariantName: "Ranked:Oddball", DeclaredMode: decfilm.ModeOddball, TeamScores: &[2]int{150, 240}, TeamRoundsWon: &rounds, Players: []build.StatsPlayer{{XUID: "1", TeamID: 0}}}
	payload := map[string]any{"Teams": []any{map[string]any{"TeamId": float64(0), "Stats": map[string]any{"CoreStats": map[string]any{"RoundsWon": float64(0)}}}, map[string]any{"TeamId": float64(1), "Stats": map[string]any{"CoreStats": map[string]any{"RoundsWon": float64(4)}}}}}
	header := contextJSON{}
	contextScore(header, stats, payload, "1")
	if header["score_kind"] != "rounds" || header["score_label"] != "3 - 1" || header["score_points_label"] != "150 - 240" {
		t.Fatalf("fresh rounds must beat the stale payload and the cumulative points: %v", header)
	}
}

// TestContextScoreRoundsTotalGuard pins the LevelUp RoundsTotal guard: a variant whose
// teams never had rounds to read (total < 2) falls back to the points, never inventing
// a 0 - 0 round reading.
func TestContextScoreRoundsTotalGuard(t *testing.T) {
	rounds := [2][3]int{{1, 0, 0}, {0, 0, 0}}
	stats := build.Stats{GameVariantName: "Ranked:Oddball", DeclaredMode: decfilm.ModeOddball, TeamScores: &[2]int{90, 120}, TeamRoundsWon: &rounds, Players: []build.StatsPlayer{{XUID: "1", TeamID: 0}}}
	payload := map[string]any{"Teams": []any{map[string]any{"TeamId": float64(0), "Stats": map[string]any{"CoreStats": map[string]any{"RoundsWon": float64(0)}}}, map[string]any{"TeamId": float64(1), "Stats": map[string]any{"CoreStats": map[string]any{"RoundsWon": float64(0)}}}}}
	header := contextJSON{}
	contextScore(header, stats, payload, "1")
	if header["score_kind"] != "points" || header["score_label"] != "90 - 120" {
		t.Fatalf("no rounds played: the points must stand: %v", header)
	}
}

// TestContextOutcome pins the header outcome for the viewing player: xuid narrows to that
// player's own line (LevelUp serves the caller's result), empty xuid means "any
// participant" so a plain viewer still gets a result, and the colors/tokens are LevelUp's.
func TestContextOutcome(t *testing.T) {
	payload := map[string]any{"Players": []any{
		map[string]any{"PlayerId": "xuid(2)", "Outcome": float64(3)},
		map[string]any{"PlayerId": "xuid(1)", "Outcome": float64(2)},
	}}
	for _, tc := range []struct {
		xuid  string
		want  string
		token string
		color string
	}{
		{"1", "win", "outcome-win", "#22c55e"},
		{"2", "loss", "outcome-loss", "#ef4444"},
		{"", "loss", "outcome-loss", "#ef4444"},
	} {
		header := contextJSON{"outcome_color": "#94a3b8"}
		contextOutcome(header, payload, tc.xuid)
		if header["outcome"] != tc.want || header["outcome_color_token"] != tc.token || header["outcome_color"] != tc.color || header["outcome_code"] == nil {
			t.Errorf("xuid %q: %v", tc.xuid, header)
		}
	}
	// No readable outcome: the neutral default stands.
	header := contextJSON{"outcome_color": "#94a3b8"}
	contextOutcome(header, map[string]any{"Players": []any{map[string]any{"PlayerId": "xuid(1)"}}}, "1")
	if header["outcome"] != nil || header["outcome_color"] != "#94a3b8" {
		t.Fatalf("absent outcome must not claim: %v", header)
	}
}

// TestContextScoreTimelineKind pins the [score_timeline] table on the DECLARED mode: a name
// decides nothing, an undeclared or curve mode keeps the client default (absent).
func TestContextScoreTimelineKind(t *testing.T) {
	for _, tc := range []struct {
		mode string
		want any
	}{
		{decfilm.ModeSlayer, "hidden"},
		{decfilm.ModeCTF, "events"},
		{decfilm.ModeKOTH, "events"},
		{decfilm.ModeAssault, "events"},
		{decfilm.ModeOddball, nil},
		{decfilm.ModeStrongholds, nil},
		{"Ranked:King of the Hill", nil},
		{"", nil},
	} {
		header := contextJSON{}
		contextScoreTimelineKind(header, tc.mode)
		if header["score_timeline_kind"] != tc.want {
			t.Errorf("mode %q = %v, want %v", tc.mode, header["score_timeline_kind"], tc.want)
		}
	}
}

// TestContextRegulationSeconds pins the clock the variant declares, from cached films' facts:
// Ranked Slayer 720 s (139134df), Big Team CTF 900 s (f4a81842, ended at 4:33 by captures); no
// clock on a rounds match (One Flag a6f5464f, 240 s a round, 5 rounds), on King of the Hill
// (300 s declared, d01ba030 ran 11:49), on a match that ran past limit and overtime, or when the
// film declares no limit (Ranked Strongholds).
func TestContextRegulationSeconds(t *testing.T) {
	sec := func(v int64) *int64 { return &v }
	declared := func(mode string, limit *int64) build.Declaration {
		return build.Declaration{Mode: decfilm.DeclaredMode{Mode: mode}, InfoRead: true, Info: decfilm.InfosDeMatch{DureeSecondes: limit}}
	}
	payload := func(played string, rounds float64) map[string]any {
		team := map[string]any{"Stats": map[string]any{"CoreStats": map[string]any{"RoundsWon": rounds, "RoundsLost": float64(0)}}}
		return map[string]any{"MatchInfo": map[string]any{"PlayableDuration": played}, "Teams": []any{team}}
	}
	for _, tc := range []struct {
		name string
		d    build.Declaration
		p    map[string]any
		want int
		ok   bool
	}{
		{"ranked slayer", declared(decfilm.ModeSlayer, sec(720)), payload("PT12M3.5S", 1), 720, true},
		{"big team ctf", declared(decfilm.ModeCTF, sec(900)), payload("PT4M33.719S", 1), 900, true},
		{"one flag rounds", declared(decfilm.ModeCTF, sec(240)), payload("PT19M13.451S", 3), 0, false},
		{"king of the hill", declared(decfilm.ModeKOTH, sec(300)), payload("PT11M49.609S", 1), 0, false},
		{"ran past the limit", declared(decfilm.ModeSlayer, sec(300)), payload("PT9M0S", 1), 0, false},
		{"no declared limit", declared(decfilm.ModeStrongholds, nil), payload("PT14M42S", 1), 0, false},
		{"no film", build.Declaration{}, payload("PT12M0S", 1), 0, false},
	} {
		got, ok := contextRegulationSeconds(tc.d, tc.p)
		if got != tc.want || ok != tc.ok {
			t.Errorf("%s = %d,%v, want %d,%v", tc.name, got, ok, tc.want, tc.ok)
		}
	}
}
func TestContextWithoutStats(t *testing.T) {
	rec := get(t, newTestHandlers(newFakeStore(t), nil), "/api/matches/abc/context", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("missing stats: %d %s", rec.Code, rec.Body.String())
	}
}

func TestContextObjective(t *testing.T) {
	row := contextJSON{}
	fillContextObjective(row, map[string]any{"OddballStats": map[string]any{"SkullGrabs": float64(2), "TimeAsSkullCarrier": "PT1M2.5S"}, "VipStats": map[string]any{"TimesSelectedAsVip": float64(3)}})
	objective, _ := row["objective"].(contextJSON)
	if objective["skull_grabs"] != float64(2) || objective["time_as_skull_carrier_seconds"] != 62.5 || objective["times_selected_as_vip"] != float64(3) {
		t.Fatalf("objective: %v", objective)
	}
}

func TestContextKillDetails(t *testing.T) {
	root := newFakeStore(t)
	path, _ := root.MatchReplayPath("abc")
	if err := root.WriteFile(path, gzipJSON(t, []byte(`{"killCauses":[{"feedMs":30000,"killer":"1","victim":"2"},{"feedMs":31000,"killer":"1","victim":"3"}]}`))); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(variantPath(root, "abc", "kill-details.json"), []byte(`[{"time_ms":30000,"killer":"1","assist_state":"named","assist_gamertag":"Helper","killer_damage_pct":75,"weapon_key":"hinf_br75"},{"time_ms":31000,"killer":"1","weapon_key":"hinf_s7_sniper"}]`)); err != nil {
		t.Fatal(err)
	}
	// The icon set's index.json: the weapon key -> contour file map the kill feed reads.
	// hinf_s7_sniper has no entry: that kill keeps its key and gets no icon URL.
	if err := root.WriteFile(filepath.Join(weaponicons.OutDir(root.Dir()), "index.json"), []byte(`[{"index":0,"style":"contour","file":"contour-00.png","arme":"hinf_br75","source_tag":"bc17adf1"},{"index":0,"style":"silhouette","file":"silhouette-00.png","arme":"hinf_br75"}]`)); err != nil {
		t.Fatal(err)
	}
	result, err := buildContext(root, "abc", "")
	if err != nil {
		t.Fatal(err)
	}
	events := result["highlight_events"].([]contextJSON)
	if len(events) != 2 || events[0]["assist_gamertag"] != "Helper" || events[0]["killer_damage_pct"] != 75 || events[0]["weapon_key"] != "hinf_br75" {
		t.Fatalf("events: %v", events)
	}
	if events[0]["weapon_image_url"] != "/static/weapons-assets/halo_infinite/jeu/contour-00.png" || events[0]["weapon_image_tinted"] != true {
		t.Fatalf("weapon icon: %v", events[0])
	}
	if events[1]["weapon_image_url"] != nil || events[1]["weapon_image_tinted"] != nil {
		t.Fatalf("unmapped key must carry no icon: %v", events[1])
	}
}

// TestContextKillfeedIcons — every kill whose source the build named gets the game's kill
// feed sprite: melee (sprite, no weapon key), a grenade from a kill-details.json written
// before the sprite field (weapon key only, sprite from the killicon rules), a registry
// weapon (the kill feed sprite wins over the contour); a sprite the set lacks and no key
// get no icon.
func TestContextKillfeedIcons(t *testing.T) {
	root := newFakeStore(t)
	path, _ := root.MatchReplayPath("abc")
	if err := root.WriteFile(path, gzipJSON(t, []byte(`{"killCauses":[{"feedMs":30000,"killer":"1","victim":"2"},{"feedMs":31000,"killer":"1","victim":"3"},{"feedMs":32000,"killer":"1","victim":"4"},{"feedMs":33000,"killer":"1","victim":"5"}]}`))); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(variantPath(root, "abc", "kill-details.json"), []byte(`[{"time_ms":30000,"killer":"1","killfeed_sprite":"killfeed-65"},{"time_ms":31000,"killer":"1","weapon_key":"hinf_frag_grenade"},{"time_ms":32000,"killer":"1","weapon_key":"hinf_br75","killfeed_sprite":"killfeed-00"},{"time_ms":33000,"killer":"1","killfeed_sprite":"killfeed-99"}]`)); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(filepath.Join(weaponicons.OutDir(root.Dir()), "index.json"), []byte(`[{"index":0,"style":"contour","file":"contour-00.png","arme":"hinf_br75"},{"index":0,"style":"killfeed","file":"killfeed-00.png"},{"index":46,"style":"killfeed","file":"killfeed-46.png"},{"index":65,"style":"killfeed","file":"killfeed-65.png"}]`)); err != nil {
		t.Fatal(err)
	}
	result, err := buildContext(root, "abc", "")
	if err != nil {
		t.Fatal(err)
	}
	events := result["highlight_events"].([]contextJSON)
	if len(events) != 4 {
		t.Fatalf("events: %v", events)
	}
	const prefix = "/static/weapons-assets/halo_infinite/jeu/"
	for i, want := range []string{prefix + "killfeed-65.png", prefix + "killfeed-46.png", prefix + "killfeed-00.png", ""} {
		got, _ := events[i]["weapon_image_url"].(string)
		if got != want {
			t.Errorf("kill %d: icon %q, want %q (%v)", i, got, want, events[i])
		}
		if (want != "") != (events[i]["weapon_image_tinted"] == true) {
			t.Errorf("kill %d: tinted flag %v", i, events[i]["weapon_image_tinted"])
		}
	}
	if events[0]["weapon_key"] != nil {
		t.Errorf("melee carries no weapon key: %v", events[0])
	}
}

// TestContextKillSourceFromTag — a detail that carries its damage tag is resolved with today's
// killicon rules, not the rules of its build: the Falcon's grenade launcher (stored with no key
// and no sprite, rule added 2026-12-01), the spike grenade (stored with its sprite, key added the
// same day), melee and splatter keep their sprite and get no key, and a label that names two
// weapons (Needler / Plasma Pistol) without a shot to tell them apart lists both.
func TestContextKillSourceFromTag(t *testing.T) {
	root := newFakeStore(t)
	path, _ := root.MatchReplayPath("abc")
	if err := root.WriteFile(path, gzipJSON(t, []byte(`{"killCauses":[{"feedMs":30000,"killer":"1","victim":"2"},{"feedMs":31000,"killer":"1","victim":"3"},{"feedMs":32000,"killer":"1","victim":"4"},{"feedMs":33000,"killer":"1","victim":"5"},{"feedMs":34000,"killer":"1","victim":"6"}]}`))); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(variantPath(root, "abc", "kill-details.json"), []byte(`[{"time_ms":30000,"killer":"1","source_tag":"674a7d69"},{"time_ms":31000,"killer":"1","killfeed_sprite":"killfeed-49","source_tag":"ee2d686d"},{"time_ms":32000,"killer":"1","killfeed_sprite":"killfeed-65","source_tag":"daa03c35"},{"time_ms":33000,"killer":"1","killfeed_sprite":"killfeed-60","source_tag":"0000005f"},{"time_ms":34000,"killer":"1","source_tag":"0000dcb1"}]`)); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(filepath.Join(weaponicons.OutDir(root.Dir()), "index.json"), []byte(`[{"index":49,"style":"killfeed","file":"killfeed-49.png"},{"index":60,"style":"killfeed","file":"killfeed-60.png"},{"index":65,"style":"killfeed","file":"killfeed-65.png"},{"index":87,"style":"killfeed","file":"killfeed-87.png"}]`)); err != nil {
		t.Fatal(err)
	}
	result, err := buildContext(root, "abc", "")
	if err != nil {
		t.Fatal(err)
	}
	events := result["highlight_events"].([]contextJSON)
	if len(events) != 5 {
		t.Fatalf("events: %v", events)
	}
	const prefix = "/static/weapons-assets/halo_infinite/jeu/"
	for i, want := range []struct{ key, icon string }{
		{"hinf_falcon_gl", prefix + "killfeed-87.png"},
		{"hinf_spike_grenade", prefix + "killfeed-49.png"},
		{"", prefix + "killfeed-65.png"},
		{"", prefix + "killfeed-60.png"},
		{"", ""},
	} {
		key, _ := events[i]["weapon_key"].(string)
		icon, _ := events[i]["weapon_image_url"].(string)
		if key != want.key || icon != want.icon {
			t.Errorf("kill %d: key %q icon %q, want %q %q (%v)", i, key, icon, want.key, want.icon, events[i])
		}
	}
	if shared, _ := events[4]["weapon_shared"].([]string); len(shared) != 2 || shared[0] != "hinf_needler" || shared[1] != "hinf_plasma_pistol" {
		t.Errorf("Needler / Plasma Pistol without a shot: %v", events[4])
	}
}

// TestContextKillWeaponName: a kill names one weapon, by its name in the weapon table, whatever the
// damage table's label says; a kill the film cannot settle between two weapons keeps both names.
func TestContextKillWeaponName(t *testing.T) {
	root := newFakeStore(t)
	path, _ := root.MatchReplayPath("abc")
	if err := root.WriteFile(path, gzipJSON(t, []byte(`{"killCauses":[{"feedMs":30000,"killer":"1","victim":"2"},{"feedMs":31000,"killer":"1","victim":"3"},{"feedMs":32000,"killer":"1","victim":"4"}]}`))); err != nil {
		t.Fatal(err)
	}
	const both = "Bandit Evo / M392 Bandit"
	if err := root.WriteFile(variantPath(root, "abc", "kill-details.json"), []byte(`[{"time_ms":30000,"killer":"1","weapon_key":"hinf_bandit_evo","weapon_label":"`+both+`"},{"time_ms":31000,"killer":"1","weapon_key":"hinf_bandit","weapon_label":"`+both+`"},{"time_ms":32000,"killer":"1","killfeed_sprite":"killfeed-65","weapon_label":"Melee"}]`)); err != nil {
		t.Fatal(err)
	}
	result, err := buildContext(root, "abc", "")
	if err != nil {
		t.Fatal(err)
	}
	events := result["highlight_events"].([]contextJSON)
	if len(events) != 3 {
		t.Fatalf("events: %v", events)
	}
	for i, want := range []string{"Bandit Evo", both, "Melee"} {
		if events[i]["weapon_label"] != want {
			t.Errorf("kill %d: label %v, want %q", i, events[i]["weapon_label"], want)
		}
	}
}

// TestContextKillDetailsAbsent pins the d01ba030 regression: a match whose film decode
// left no kill-details.json (stored before the build wrote it, or an unpublishable
// killsource) must still serve 200 with its kills, minus the weapon fields, and not
// turn the absence of the file into an error.
func TestContextKillDetailsAbsent(t *testing.T) {
	root := newFakeStore(t)
	path, _ := root.MatchReplayPath("abc")
	if err := root.WriteFile(path, gzipJSON(t, []byte(`{"killCauses":[{"feedMs":30000,"killer":"1","victim":"2"},{"feedMs":31000,"killer":"1","victim":"3"}]}`))); err != nil {
		t.Fatal(err)
	}
	result, err := buildContext(root, "abc", "")
	if err != nil {
		t.Fatalf("absent kill-details must not fail the context: %v", err)
	}
	events := result["highlight_events"].([]contextJSON)
	if len(events) != 2 {
		t.Fatalf("kills: %v", events)
	}
	for i, e := range events {
		for _, field := range []string{"weapon_key", "weapon_image_url", "weapon_image_tinted", "weapon_label", "assist_state", "assist_gamertag"} {
			if e[field] != nil {
				t.Fatalf("event %d: absent details must not stamp %s: %v", i, field, e)
			}
		}
	}
}

func TestContextDerivedScoreboard(t *testing.T) {
	root := newFakeStore(t)
	raw := []byte(`{"MatchInfo":{},"Players":[{"PlayerId":"xuid(1)","Gamertag":"Alpha","LastTeamId":0,"ParticipationInfo":{"FirstJoinedTime":"2026-01-01T00:00:20.926Z"},"PlayerTeamStats":[{"Stats":{"CoreStats":{"Kills":2,"Deaths":1,"Assists":3,"DamageDealt":900,"DamageTaken":450,"AverageLifeDuration":"PT29.8S","Medals":[{"NameId":1512363953,"Count":2}]}}}]}]}`)
	if err := root.WriteFile(variantPath(root, "abc", "stats-full.json"), raw); err != nil {
		t.Fatal(err)
	}
	rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context?xuid=1", nil)
	var got struct {
		Scoreboard []map[string]any `json:"scoreboard"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Scoreboard) == 0 {
		t.Fatalf("response: %s", rec.Body.String())
	}
	row := got.Scoreboard[0]
	for key, want := range map[string]any{"avg_life_seconds": float64(29), "first_joined_time": "2026-01-01T00:00:20Z", "perfect_kills": float64(2)} {
		if row[key] != want {
			t.Errorf("%s = %v, want %v", key, row[key], want)
		}
	}
}

func TestContextWaypointURL(t *testing.T) {
	root := newFakeStore(t)
	if err := root.WriteFile(variantPath(root, "abc", "match.json"), []byte(`{"matchId":"abc","mapAssetId":"map"}`)); err != nil {
		t.Fatal(err)
	}
	raw := []byte(`{"MatchInfo":{"MapVariant":{"AssetId":"map"}},"Players":[]}`)
	if err := root.WriteFile(variantPath(root, "abc", "stats-full.json"), raw); err != nil {
		t.Fatal(err)
	}
	rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context", nil)
	var got struct {
		Header map[string]any `json:"header"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Header["waypoint_url"] != "https://www.halowaypoint.com/halo-infinite/matches/abc" {
		t.Fatalf("response: %s", rec.Body.String())
	}
}

func TestContextMode(t *testing.T) {
	root := newFakeStore(t)
	raw := []byte(`{"MatchInfo":{"UgcGameVariant":{"PublicName":"Ranked:Oddball"}},"Players":[{"PlayerId":"xuid(1)","Gamertag":"A","PlayerTeamStats":[{"Stats":{"CoreStats":{"Kills":10,"Deaths":1,"Assists":3,"PersonalScore":1000,"KDA":10,"Accuracy":80,"DamageDealt":1000,"DamageTaken":300}}}]},{"PlayerId":"xuid(2)","Gamertag":"B","PlayerTeamStats":[{"Stats":{"CoreStats":{"Kills":1,"Deaths":10,"Assists":0,"PersonalScore":100,"KDA":-9,"Accuracy":20,"DamageDealt":200,"DamageTaken":1000}}}]}]}`)
	if err := root.WriteFile(variantPath(root, "abc", "stats-full.json"), raw); err != nil {
		t.Fatal(err)
	}
	rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context", nil)
	var got struct {
		Header     map[string]any   `json:"header"`
		Scoreboard []map[string]any `json:"scoreboard"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Header["mode_ui"] != "Oddball" || got.Header["mode_category"] != "Ranked" || len(got.Scoreboard) != 2 {
		t.Fatalf("response: %s", rec.Body.String())
	}
}

func TestContextStaticAssets(t *testing.T) {
	root := newFakeStore(t)
	for _, p := range []string{"static/medals/halo_infinite/42.png", "static/maps/halo_infinite/map.png"} {
		if err := root.WriteFile(filepath.Join(root.Dir(), filepath.FromSlash(p)), []byte("image-data")); err != nil {
			t.Fatal(err)
		}
	}
	h := newTestHandlers(root, nil)
	for _, tc := range []struct {
		path string
		code int
	}{{"/static/medals/halo_infinite/42.png", 200}, {"/static/maps/halo_infinite/map.png", 200}, {"/static/medals/halo_infinite/99.png", 404}, {"/static/maps/halo_infinite/../match.json", 404}} {
		rec := get(t, h, tc.path, nil)
		if rec.Code != tc.code {
			t.Errorf("%s: %d", tc.path, rec.Code)
		}
		if tc.code == 200 && rec.Body.String() != "image-data" {
			t.Errorf("%s: %q", tc.path, rec.Body.String())
		}
	}
}

func TestContextCachedMetadata(t *testing.T) {
	root := newFakeStore(t)
	files := map[string]string{
		"stats-full.json":    `{"MatchInfo":{},"Players":[{"PlayerId":"xuid(1)","Gamertag":"A","PlayerTeamStats":[{"Stats":{"CoreStats":{"Kills":2,"Deaths":1,"Medals":[{"NameId":42,"Count":2}]}}}]}]}`,
		"skill.json":         `{"Value":[{"Id":"xuid(1)","ResultCode":0,"Result":{"StatPerformances":{"Kills":{"Expected":3.5,"StdDev":1.2},"Deaths":{"Expected":2.5,"StdDev":0.8}},"RankRecap":{"PreMatchCsr":{"Value":1500},"PostMatchCsr":{"Value":1505,"Tier":"Onyx","SubTier":0,"InitialMeasurementMatches":5}}}}]}`,
		"playlist.json":      `{"PublicName":"Ranked Arena"}`,
		"map-mode-pair.json": `{"PublicName":"Ranked:Oddball on Live Fire"}`,
	}
	for p, v := range files {
		if err := root.WriteFile(variantPath(root, "abc", p), []byte(v)); err != nil {
			t.Fatal(err)
		}
	}
	catalog := `{"Medals":[{"nameId":42,"name":{"value":"Test Medal"},"description":{"value":"Test description"},"difficultyIndex":1,"spriteIndex":0}]}`
	if err := root.WriteFile(filepath.Join(root.Dir(), "medals", "metadata.json"), []byte(catalog)); err != nil {
		t.Fatal(err)
	}
	rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context?xuid=1", nil)
	var got struct {
		Header     map[string]any   `json:"header"`
		Scoreboard []map[string]any `json:"scoreboard"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Scoreboard) != 1 {
		t.Fatalf("%s", rec.Body.String())
	}
	row := got.Scoreboard[0]
	medals, _ := row["medals"].([]any)
	rank, _ := row["skill_rank"].(map[string]any)
	if got.Header["is_ranked"] != true || got.Header["mode_ui"] != "Oddball" || got.Header["mode_category"] != "Ranked" || got.Header["playlist_label"] != "Ranked Arena" || row["expected_kills"] != 3.5 || row["deaths_stddev"] != 0.8 || rank["rating_value"] != float64(1505) || len(medals) != 1 || medals[0].(map[string]any)["label"] != "Test Medal" || medals[0].(map[string]any)["difficulty"] != "Heroic" {
		t.Fatalf("%s", rec.Body.String())
	}
}

// The skill answer's Result.TeamMmrs (team id to the team's MMR, the same on every entry) is
// carried to header.team_mmrs; a failed entry is skipped, and a skill answer without TeamMmrs
// (unranked or old matches) leaves the field absent.
func TestContextTeamMmrs(t *testing.T) {
	stats := `{"MatchInfo":{},"Players":[{"PlayerId":"xuid(2533000000000001)","Gamertag":"A","PlayerTeamStats":[{"Stats":{"CoreStats":{"Kills":2}}}]},{"PlayerId":"xuid(2533000000000002)","Gamertag":"B","PlayerTeamStats":[{"Stats":{"CoreStats":{"Kills":1}}}]}]}`
	for _, tc := range []struct {
		name  string
		skill string
		want  map[string]any
	}{
		{"present", `{"Value":[{"Id":"xuid(2533000000000003)","ResultCode":1,"Result":{"TeamMmrs":{"0":1.0,"1":2.0}}},{"Id":"xuid(2533000000000001)","ResultCode":0,"Result":{"TeamId":0,"TeamMmr":1512.3,"TeamMmrs":{"0":1512.3,"1":1498.7,"2":"NaN"}}},{"Id":"xuid(2533000000000002)","ResultCode":0,"Result":{"TeamId":1,"TeamMmr":1498.7,"TeamMmrs":{"0":9.0,"1":9.0}}}]}`, map[string]any{"0": 1512.3, "1": 1498.7}},
		{"absent", `{"Value":[{"Id":"xuid(2533000000000001)","ResultCode":0,"Result":{"StatPerformances":{"Kills":{"Expected":3.5}}}}]}`, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := newFakeStore(t)
			if err := root.WriteFile(variantPath(root, "abc", "stats-full.json"), []byte(stats)); err != nil {
				t.Fatal(err)
			}
			if err := root.WriteFile(variantPath(root, "abc", "skill.json"), []byte(tc.skill)); err != nil {
				t.Fatal(err)
			}
			rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context", nil)
			var got struct {
				Header map[string]any `json:"header"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			mmrs, has := got.Header["team_mmrs"]
			if tc.want == nil {
				if has {
					t.Fatalf("team_mmrs must be absent: %s", rec.Body.String())
				}
				return
			}
			if !reflect.DeepEqual(mmrs, tc.want) {
				t.Fatalf("team_mmrs = %v, want %v", mmrs, tc.want)
			}
		})
	}
}

func TestContextRejectsNonFiniteSkillValues(t *testing.T) {
	root := newFakeStore(t)
	stats := `{"MatchInfo":{},"Players":[{"PlayerId":"xuid(1)","Gamertag":"A","PlayerTeamStats":[{"Stats":{"CoreStats":{"Kills":2}}}]}]}`
	if err := root.WriteFile(variantPath(root, "abc", "stats-full.json"), []byte(stats)); err != nil {
		t.Fatal(err)
	}
	raw := `{"Value":[{"Id":"xuid(1)","ResultCode":0,"Result":{"StatPerformances":{"Kills":{"Expected":"NaN","StdDev":"Infinity"},"Deaths":{"Expected":"2.5"}}}}]}`
	if err := root.WriteFile(variantPath(root, "abc", "skill.json"), []byte(raw)); err != nil {
		t.Fatal(err)
	}
	rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context", nil)
	if rec.Code != 200 {
		t.Fatalf("context status %d: %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Scoreboard []map[string]any `json:"scoreboard"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	row := got.Scoreboard[0]
	if _, ok := row["expected_kills"]; ok {
		t.Fatal("NaN expectation must be omitted")
	}
	if _, ok := row["kills_stddev"]; ok {
		t.Fatal("infinite deviation must be omitted")
	}
	if row["expected_deaths"] != 2.5 {
		t.Fatalf("finite expectation missing: %v", row)
	}
}

func TestContextPlaylistLabel(t *testing.T) {
	for raw, want := range map[string]string{
		"Ranked Arena":      "Ranked Arena",
		"Ranked":            "Ranked",
		"Arena : Ascension": "Ascension",
		"arena":             "arena",
		"Super Fiesta":      "Super Fiesta",
		"Super Fiesta : X":  "X",
		"Fiesta":            "Fiesta",
		"Castle wars : X":   "X",
		"  Btb : X  ":       "X",
		"Tactical : X":      "X",
		"Community : X":     "X",
		"Firefight : X":     "X",
		"Armed Assault : X": "Armed Assault : X",
	} {
		if got := contextPlaylistLabel(raw); got != want {
			t.Errorf("%q = %q, want %q", raw, got, want)
		}
	}
}

// TestContextMedalOrder pins the medal sort rule: count descending, ties keep
// the stats-full array order. LevelUp applies no other sort (Q27BulkMedals
// orders by xuid, count DESC; ties keep medals_earned insertion order, which
// is the raw 343 stats payload order, internal/sync/transforms.go ExtractMedals).
func TestContextMedalOrder(t *testing.T) {
	root := newFakeStore(t)
	raw := []byte(`{"MatchInfo":{},"Players":[{"PlayerId":"xuid(1)","Gamertag":"A","PlayerTeamStats":[{"Stats":{"CoreStats":{"Kills":1,"Deaths":1,"Medals":[{"NameId":42,"Count":1},{"NameId":43,"Count":3},{"NameId":44,"Count":1}]}}}]}]}`)
	if err := root.WriteFile(variantPath(root, "abc", "stats-full.json"), raw); err != nil {
		t.Fatal(err)
	}
	catalog := `{"Medals":[{"nameId":42,"name":{"value":"A"},"difficultyIndex":0},{"nameId":43,"name":{"value":"B"},"difficultyIndex":1},{"nameId":44,"name":{"value":"C"},"difficultyIndex":0}]}`
	if err := root.WriteFile(filepath.Join(root.Dir(), "medals", "metadata.json"), []byte(catalog)); err != nil {
		t.Fatal(err)
	}
	rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context?xuid=1", nil)
	var got struct {
		Scoreboard []map[string]any `json:"scoreboard"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	medals, _ := got.Scoreboard[0]["medals"].([]any)
	want := []float64{43, 42, 44}
	if len(medals) != len(want) {
		t.Fatalf("medals: %v", medals)
	}
	for i, id := range want {
		if medals[i].(map[string]any)["medal_id"] != id {
			t.Fatalf("medal order: %v", medals)
		}
	}
}

func TestContextMedalDifficulty(t *testing.T) {
	for index, want := range map[int]string{0: "Normal", 1: "Heroic", 2: "Legendary", 3: "Mythic", -1: "Normal", 9: "Normal"} {
		if got := contextMedalDifficulty(index); got != want {
			t.Errorf("index %d = %q, want %q", index, got, want)
		}
	}
}

func TestContextMedalEventMetadata(t *testing.T) {
	root := newFakeStore(t)
	if err := root.WriteFile(variantPath(root, "abc", "events.json"), []byte(`[{"XUID":1,"EventType":"medal","TimeMS":1000,"TypeHint":50,"MedalType":26}]`)); err != nil {
		t.Fatal(err)
	}
	catalog := `{"Medals":[{"nameId":42,"name":{"value":"Killjoy"},"description":{"value":"End a spree"},"difficultyIndex":0,"typeIndex":0}],"types":["spree","mode"]}`
	if err := root.WriteFile(filepath.Join(root.Dir(), "medals", "metadata.json"), []byte(catalog)); err != nil {
		t.Fatal(err)
	}
	rec := get(t, newTestHandlers(root, nil), "/api/matches/abc/context", nil)
	var got struct {
		Events []map[string]any `json:"highlight_events"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Events) != 1 || got.Events[0]["medal_name_id"] != float64(42) || got.Events[0]["medal_label"] != "Killjoy" || got.Events[0]["medal_description"] != "End a spree" || got.Events[0]["medal_image_url"] != "/static/medals/halo_infinite/42.png" ||
		got.Events[0]["medal_type"] != "spree" || got.Events[0]["medal_difficulty"] != "Normal" {
		t.Fatalf("%s", rec.Body.String())
	}
}
