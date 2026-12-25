// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
	"github.com/llampwall/infinite-theater-3d/internal/haloauth"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// TestRemoteScoreNegative — a team score below zero (the service's value for a team without a
// real score) answers no score at all, while a real 0 - 0 is still a score.
func TestRemoteScoreNegative(t *testing.T) {
	payload := func(a, b int) []byte {
		return []byte(fmt.Sprintf(`{"MatchInfo":{},"Players":[{"PlayerId":"xuid(123)","LastTeamId":0}],"Teams":[`+
			`{"TeamId":0,"Outcome":0,"Stats":{"CoreStats":{"Score":%d}}},`+
			`{"TeamId":1,"Outcome":0,"Stats":{"CoreStats":{"Score":%d}}}]}`, a, b))
	}
	if read, ok := remoteScoreOf(payload(-1, 0), "Ranked:Slayer"); ok {
		t.Fatalf("negative score answered: %+v", read.score)
	}
	read, ok := remoteScoreOf(payload(0, 0), "Ranked:Slayer")
	if !ok || read.score.TeamScores != [2]int{0, 0} {
		t.Fatalf("0 - 0 not answered: ok=%v %+v", ok, read.score)
	}
}

// TestRemoteScores — the scores route reads each id's stats once: an Oddball variant by
// rounds and anything else by points, each team's outcome, and the side of the signed-in
// account or of the searched gamertag; a failed id is left out, a repeat is served from the
// cache, and a malformed id is refused before any service call.
func TestRemoteScores(t *testing.T) {
	stats := func(variant string, scores, rounds [2]int, teams map[string]int) string {
		var players []string
		for xuid, team := range teams {
			players = append(players, fmt.Sprintf(`{"PlayerId":"xuid(%s)","LastTeamId":%d}`, xuid, team))
		}
		outcome := func(i int) int {
			if scores[i] > scores[1-i] || rounds[i] > rounds[1-i] {
				return 2
			}
			return 3
		}
		return fmt.Sprintf(`{"MatchInfo":{"UgcGameVariant":{"AssetId":"%s","VersionId":"v"}},"Players":[%s],"Teams":[`+
			`{"TeamId":0,"Outcome":%d,"Stats":{"CoreStats":{"Score":%d,"RoundsWon":%d,"RoundsLost":%d}}},`+
			`{"TeamId":1,"Outcome":%d,"Stats":{"CoreStats":{"Score":%d,"RoundsWon":%d,"RoundsLost":%d}}}]}`,
			variant, strings.Join(players, ","), outcome(0), scores[0], rounds[0], rounds[1], outcome(1), scores[1], rounds[1], rounds[0])
	}
	var mu sync.Mutex
	statsCalls := map[string]int{}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/matches/0dd/stats", "/matches/5a1/stats", "/matches/bad/stats":
			mu.Lock()
			statsCalls[r.URL.Path]++
			mu.Unlock()
		}
		switch r.URL.Path {
		case "/ugcGameVariants/odd/versions/v":
			fmt.Fprint(w, `{"PublicName":"Ranked:Oddball"}`)
		case "/ugcGameVariants/slayer/versions/v":
			fmt.Fprint(w, `{"PublicName":"Ranked:Slayer"}`)
		case "/matches/0dd/stats":
			fmt.Fprint(w, stats("odd", [2]int{40, 200}, [2]int{0, 2}, map[string]int{"123": 1, "999": 0}))
		case "/matches/5a1/stats":
			fmt.Fprint(w, stats("slayer", [2]int{50, 49}, [2]int{1, 0}, map[string]int{"999": 0}))
		case "/users/gt(Other Player)":
			fmt.Fprint(w, `{"xuid":"999"}`)
		default:
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := newServerHandlers(root, "", nil, weapons.Catalog{}, testLabelCatalog)
	api := haloapi.New(s.Client(), haloapi.Endpoints{Stats: s.URL, Discovery: s.URL, Economy: s.URL, Profile: s.URL}, "synthetic", "synthetic")
	h.remote.client = func(context.Context) (*haloapi.Client, haloauth.Credentials, error) {
		return api, haloauth.Credentials{XUID: "123"}, nil
	}
	get := func(url string) (int, map[string]remoteScore) {
		r := httptest.NewRecorder()
		h.ServeHTTP(r, httptest.NewRequest("GET", url, nil))
		var out map[string]remoteScore
		_ = json.Unmarshal(r.Body.Bytes(), &out)
		return r.Code, out
	}
	code, got := get("/api/remote/scores?ids=0dd,5a1,bad")
	if code != 200 || len(got) != 2 {
		t.Fatal(code, got)
	}
	if odd := got["0dd"]; odd.TeamScores != [2]int{0, 2} || odd.Outcomes != [2]string{"loss", "win"} || odd.ViewerTeam != 1 {
		t.Fatalf("oddball: %+v", odd)
	}
	if slayer := got["5a1"]; slayer.TeamScores != [2]int{50, 49} || slayer.Outcomes != [2]string{"win", "loss"} || slayer.ViewerTeam != -1 {
		t.Fatalf("slayer: %+v", slayer)
	}
	code, got = get("/api/remote/scores?ids=0dd,5a1&gamertag=Other%20Player")
	if code != 200 || got["0dd"].ViewerTeam != 0 || got["5a1"].ViewerTeam != 0 {
		t.Fatal(code, got)
	}
	if statsCalls["/matches/0dd/stats"] != 1 || statsCalls["/matches/5a1/stats"] != 1 || statsCalls["/matches/bad/stats"] == 0 {
		t.Fatalf("stats calls: %v", statsCalls)
	}
	before := len(statsCalls)
	if code, _ := get("/api/remote/scores?ids=0dd,x(1)"); code != 400 {
		t.Fatal(code)
	}
	if code, _ := get("/api/remote/scores?ids=" + strings.Repeat("a,", remoteScoreLimit+1)); code != 400 {
		t.Fatal(code)
	}
	if len(statsCalls) != before {
		t.Fatal("a refused request reached the service")
	}
	h.readOnly = true
	r := httptest.NewRecorder()
	h.readOnlyHandler().ServeHTTP(r, httptest.NewRequest("GET", "/api/remote/scores?ids=0dd", nil))
	if r.Code != 401 {
		t.Fatal(r.Code)
	}
}
