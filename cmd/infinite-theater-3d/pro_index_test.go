// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"strings"
	"testing"
)

const proIndexSample = `{"MatchId":"m1","MatchInfo":{"StartTime":"2026-11-28T19:59:17.437Z","EndTime":"2026-11-28T20:10:49.798Z",
"Duration":"PT11M11.5S","PlayableDuration":"PT1H0.25S","GameVariantCategory":15,
"MapVariant":{"AssetId":"map-a","VersionId":"map-v"},"UgcGameVariant":{"AssetId":"mode-a","VersionId":"mode-v"},
"Playlist":{"AssetId":"pl-a","VersionId":"pl-v"},"TeamsEnabled":true},
"Teams":[{"TeamId":0,"Outcome":3,"Rank":2,"Stats":{"CoreStats":{"Score":1}}},{"TeamId":1,"Outcome":2,"Rank":1,"Stats":{"CoreStats":{"Score":4}}}],
"Players":[
 {"PlayerId":"xuid(2533274800000001)","PlayerType":1,"BotAttributes":null,"LastTeamId":1,"Outcome":2,"Rank":1,
  "ParticipationInfo":{"PresentAtBeginning":true,"TimePlayed":"PT30S","LastLeaveTime":null},
  "PlayerTeamStats":[{"TeamId":0,"Stats":{"CoreStats":{"Kills":99}}},
   {"TeamId":1,"Stats":{"CoreStats":{"Kills":18,"KDA":5.5,"AverageLifeDuration":"PT28.4S","EmpAssists":0,
    "Medals":[{"NameId":1,"Count":7},{"NameId":2,"Count":3}],"PersonalScores":[{"NameId":3,"Count":1}]},
    "CaptureTheFlagStats":{"FlagCaptures":1,"TimeAsFlagCarrier":"PT8.2S"},"PvpStats":{"Kills":18}}}]},
 {"PlayerId":"bid(1.2.3)","PlayerType":2,"BotAttributes":{"Difficulty":1},"LastTeamId":0,"Outcome":3,"Rank":5,
  "PlayerTeamStats":[{"TeamId":0,"Stats":{"CoreStats":{"Kills":2,"Medals":[]}}}]}]}`

func TestProIndexMatchRows(t *testing.T) {
	var sf statsFull
	if err := json.Unmarshal([]byte(proIndexSample), &sf); err != nil {
		t.Fatal(err)
	}
	row, prows := proIndexMatchRows(&sf)
	want := map[string]string{
		"match_id": "m1", "duration_seconds": "671.5", "playable_duration_seconds": "3600.25",
		"map_asset_id": "map-a", "mode_version_id": "mode-v", "playlist_id": "pl-a", "is_custom": "0",
		"teams_enabled": "1", "team0_score": "1", "team1_score": "4", "team_scores": "0:1;1:4",
		"game_variant_category": "15", "player_count": "2", "bot_count": "1",
	}
	for k, v := range want {
		if row[k] != v {
			t.Errorf("match %s = %q, want %q", k, row[k], v)
		}
	}
	if len(prows) != 2 {
		t.Fatalf("%d player rows, want 2", len(prows))
	}
	p := prows[0].row
	wantP := map[string]string{
		"xuid": "2533274800000001", "is_bot": "0", "team_id": "1", "outcome": "2", "rank": "1",
		"kills": "18", "kda": "5.5", "average_life_duration": "28.4", "emp_assists": "0", "medal_count": "10",
		"present_at_beginning": "1", "time_played": "30",
		"mode_flag_captures": "1", "mode_time_as_flag_carrier": "8.2",
	}
	for k, v := range wantP {
		if p[k] != v {
			t.Errorf("player %s = %q, want %q", k, p[k], v)
		}
	}
	for _, c := range prows[0].order {
		if c == "medals" || c == "personal_scores" || c == "last_leave_time" || strings.HasPrefix(c, "mode_kills") {
			t.Errorf("unexpected column %s", c)
		}
	}
	b := prows[1].row
	if b["is_bot"] != "1" || b["xuid"] != "bid(1.2.3)" || b["medal_count"] != "0" {
		t.Errorf("bot row = %v", b)
	}
}

func TestLatestGamertags(t *testing.T) {
	got := latestGamertags(map[string][]nameSeen{
		"1": {{"2026-03-01T00:00:00Z", "Old Name"}, {"2026-11-01T00:00:00Z", "New Name"}, {"2026-06-01T00:00:00Z", "Mid Name"}},
		"2": {{"2026-01-01T00:00:00Z", "Only"}},
	})
	if got["1"] != "New Name" || got["2"] != "Only" || len(got) != 2 {
		t.Fatalf("latestGamertags = %v", got)
	}
}

func TestProIndexHelpers(t *testing.T) {
	for in, want := range map[string]string{"PersonalScore": "personal_score", "KDA": "kda", "EmpAssists": "emp_assists", "Score": "score"} {
		if got := snakeCase(in); got != want {
			t.Errorf("snakeCase(%q) = %q, want %q", in, got, want)
		}
	}
	for in, want := range map[string]string{"PT22.7S": "22.7", "PT1M": "60", "2026-11-28T19:59:17Z": "", "PT": ""} {
		if got := isoDurationSeconds(in); got != want {
			t.Errorf("isoDurationSeconds(%q) = %q, want %q", in, got, want)
		}
	}
	tbl := newProIndexTable("t", "match_id", "a", "b", "c")
	tbl.add(map[string]string{"match_id": "1", "a": "1", "b": "1.5", "c": "x"}, nil)
	tbl.add(map[string]string{"match_id": "2", "a": "", "b": "2", "c": "1"}, nil)
	for col, want := range map[string]string{"match_id": "TEXT", "a": "INTEGER", "b": "REAL", "c": "TEXT"} {
		if got := columnType(tbl, col); got != want {
			t.Errorf("columnType(%s) = %s, want %s", col, got, want)
		}
	}
}
