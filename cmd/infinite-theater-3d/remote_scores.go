// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// remote_scores.go: the final score of matches that are not stored yet, for the match list's
// recent and searched rows (GET /api/remote/scores?ids=a,b,c[&gamertag=]). The service's match
// history carries no score, so each row costs one match stats request (haloapi.Client.Stats,
// the same payload a fetch stores as stats-full.json). The page asks after the list has
// arrived, so the list never waits on them, and the answers are kept for the process: a
// finished match's score never changes.

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"

	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
)

// remoteScore is one match's result as the list shows it: the per-team reading (rounds for an
// Oddball variant, else points, as matchlistReading reads a stored match), each team's
// outcome ("win", "loss", "tie", "" when the service gives none), and the team of the player
// the list is for (ViewerTeam, -1 when that player is not in the match or not on team 0 or 1),
// so the row reads from that player's side.
type remoteScore struct {
	TeamScores [2]int    `json:"teamScores"`
	Outcomes   [2]string `json:"outcomes"`
	ViewerTeam int       `json:"viewerTeam"`
}

// remoteScoreRead is what the cache keeps of one match: its score and every player's team by
// xuid (the stats payload names players by xuid only).
type remoteScoreRead struct {
	score remoteScore
	teams map[string]int
}

// remoteScoreLimit is the most ids one request may name (the history list's own maximum),
// remoteScoreWorkers how many stats requests run at once.
const (
	remoteScoreLimit   = 25
	remoteScoreWorkers = 6
)

// remoteScoreCache keeps every score read in this process, by match id.
type remoteScoreCache struct{ m sync.Map }

// roundsDecideVariants are the game variant names whose result is read in rounds, LevelUp's
// regulation.toml [rounds_decide] list (contextRoundsDecide reads the same rule from a stored
// film's declared mode). A remote row has no film yet, so the variant's declared public name
// is what the match states.
var roundsDecideVariants = map[string]bool{"Arena:Oddball": true, "Ranked:Oddball": true, "Oddball:Arena": true}

// remoteScoreOf reads one match stats payload. ok is false when it names no two-team score.
func remoteScoreOf(raw []byte, variant string) (remoteScoreRead, bool) {
	facts, _, _, _, err := matchFacts(raw)
	if err != nil {
		return remoteScoreRead{}, false
	}
	mode := ""
	if roundsDecideVariants[variant] {
		mode = decfilm.ModeOddball
	}
	scores, ok := matchlistReading(mode, facts.TeamScores, facts.TeamRoundsWon)
	if !ok || !scorePairReal(scores) {
		// A negative team score is the service's own value for a team without a real score
		// (a ranked game with no result): the row shows no score rather than "-1 - 0".
		return remoteScoreRead{}, false
	}
	var teams struct {
		Teams []struct {
			ID      int `json:"TeamId"`
			Outcome int `json:"Outcome"`
		} `json:"Teams"`
	}
	_ = json.Unmarshal(raw, &teams)
	read := remoteScoreRead{score: remoteScore{TeamScores: scores, ViewerTeam: -1}, teams: map[string]int{}}
	for _, t := range teams.Teams {
		if t.ID >= 0 && t.ID < 2 {
			read.score.Outcomes[t.ID] = map[int]string{1: "tie", 2: "win", 3: "loss"}[t.Outcome]
		}
	}
	for _, p := range facts.Players {
		read.teams[p.XUID] = p.TeamID
	}
	return read, true
}

// scores answers each id it could read, from viewer's side (an xuid, "" for none); an id
// whose stats request fails is left out (the row then shows no score) and is asked again
// next time.
func (c *remoteScoreCache) scores(ctx context.Context, api *haloapi.Client, ids []string, viewer string) map[string]remoteScore {
	reads := make(map[string]remoteScoreRead, len(ids))
	var mu sync.Mutex
	var wg sync.WaitGroup
	slots := make(chan struct{}, remoteScoreWorkers)
	for _, id := range ids {
		if v, ok := c.m.Load(id); ok {
			reads[id] = v.(remoteScoreRead)
			continue
		}
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			select {
			case slots <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-slots }()
			raw, err := api.Stats(ctx, id)
			if err != nil {
				return
			}
			read, ok := remoteScoreOf(raw, api.ModeName(ctx, raw))
			if !ok {
				return
			}
			c.m.Store(id, read)
			mu.Lock()
			reads[id] = read
			mu.Unlock()
		}(id)
	}
	wg.Wait()
	out := make(map[string]remoteScore, len(reads))
	for id, read := range reads {
		s := read.score
		if team, ok := read.teams[viewer]; ok && viewer != "" && team >= 0 && team < 2 {
			s.ViewerTeam = team
		}
		out[id] = s
	}
	return out
}

// matchIDValid is a loose check on an id before it reaches the service: 1 to 64 hex digits
// and dashes (a match id is a GUID).
func matchIDValid(id string) bool {
	if id == "" || len(id) > 64 {
		return false
	}
	return strings.Trim(strings.ToLower(id), "0123456789abcdef-") == ""
}

// remoteScores answers GET /api/remote/scores?ids=a,b,c: each readable id's score, read from
// the signed-in account's side, or with ?gamertag= from that player's (the list the page
// shows). The read-only mode answers as signed out, like the history route.
func (h serverHandlers) remoteScores(w http.ResponseWriter, r *http.Request) {
	if h.readOnly {
		writeJSON(w, 401, map[string]string{"error": "sign in required"})
		return
	}
	var ids []string
	for _, id := range strings.Split(r.URL.Query().Get("ids"), ",") {
		if id = strings.TrimSpace(id); id == "" {
			continue
		}
		if !matchIDValid(id) {
			writeJSON(w, 400, map[string]string{"error": "invalid match id"})
			return
		}
		ids = append(ids, id)
	}
	if len(ids) > remoteScoreLimit {
		writeJSON(w, 400, map[string]string{"error": "too many ids"})
		return
	}
	gamertag, searched := strings.TrimSpace(r.URL.Query().Get("gamertag")), r.URL.Query().Has("gamertag")
	if searched && !gamertagValid(gamertag) {
		writeJSON(w, 400, map[string]string{"error": "invalid gamertag"})
		return
	}
	if len(ids) == 0 {
		writeJSON(w, 200, map[string]remoteScore{})
		return
	}
	api, t, err := h.remote.client(r.Context())
	if err != nil {
		writeJSON(w, 401, map[string]string{"error": "sign in required"})
		return
	}
	viewer := t.XUID
	if searched {
		// The scores still come without a side when the player lookup fails: the row then
		// shows team 1 against team 2.
		if viewer, err = api.XUIDForGamertag(r.Context(), gamertag); err != nil {
			viewer = ""
		}
	}
	writeJSON(w, 200, h.scoreCache.scores(r.Context(), api, ids, viewer))
}
