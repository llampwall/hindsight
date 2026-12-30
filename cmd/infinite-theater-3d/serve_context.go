// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

type contextJSON map[string]any

type contextDocument struct {
	T0FilmMS   *int64             `json:"t0FilmMs"`
	KillCauses []replay.KillCause `json:"killCauses"`
	// Roster names the bots: a kill cause names a bot by its `bid(N.0)` (no xuid).
	Roster []replay.RosterEntry `json:"roster"`
}

func (h serverHandlers) handleContext(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !store.MatchIDValid(id) {
		writeJSON(w, http.StatusBadRequest, contextJSON{"error": "invalid match id"})
		return
	}
	result, err := buildContext(h.root, id, r.URL.Query().Get("xuid"))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, contextJSON{"error": "match_not_found", "id": id})
		} else {
			slog.Error("build match context", "id", id, "err", err)
			writeJSON(w, http.StatusInternalServerError, contextJSON{"error": "context unavailable"})
		}
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func buildContext(root *store.Root, id, xuid string) (contextJSON, error) {
	return buildContextFrom(&contextFilm{root: root, id: id}, xuid)
}

// buildContextFrom is buildContext over a document that may already be in hand (contextFilm).
func buildContextFrom(film *contextFilm, xuid string) (contextJSON, error) {
	root, id := film.root, film.id
	meta, err := root.MatchMeta(id)
	if err != nil {
		return nil, err
	}
	var stats build.Stats
	raw, err := os.ReadFile(variantPath(root, id, "stats.json"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if err == nil {
		if err = json.Unmarshal(raw, &stats); err != nil {
			return nil, err
		}
	}
	full, err := os.ReadFile(variantPath(root, id, "stats-full.json"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	var payload map[string]any
	if err == nil {
		if err = json.Unmarshal(full, &payload); err != nil {
			return nil, err
		}
		facts, _, _, _, e := matchFacts(full)
		if e != nil {
			return nil, e
		}
		if facts.GameVariantName == "" {
			facts.GameVariantName = stats.GameVariantName
		}
		stats = facts
	}
	// Every mode rule below (rounds, score timeline, clock) reads what the match DECLARES.
	declared := matchDeclaration(root, id)
	stats.DeclaredMode = declared.Mode.Mode
	rows := contextRows(meta, stats, payload, xuid)
	header := contextHeader(meta, stats, payload, xuid)
	_, err = os.Stat(variantPath(root, id, "replay.json.gz"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	header["replay_available"] = err == nil
	t0 := contextT0(payload)
	if filmT0, ok := film.t0(); ok {
		t0 = filmT0
	}
	if t0 > 0 {
		header["t0_ms"] = t0
	}
	contextTiming(header, payload, t0)
	contextOutcome(header, payload, xuid)
	events, err := contextEvents(film, rows, t0)
	if err != nil {
		return nil, err
	}
	contextScoreTimelineKind(header, declared.Mode.Mode)
	contextCached(root, id, header, rows, events)
	result := contextJSON{"header": header, "scoreboard": rows, "highlight_events": events, "media": contextJSON{"media_items": []any{}}, "source_unavailable": false}
	if declared.Mode.Mode != "" {
		// The declared mode (decfilm.DeclaredMode.Mode): the viewer's mode call reads it, never
		// the display label.
		result["declared_mode"] = declared.Mode.Mode
	}
	if score, ok := declared.ScoreToWin(); ok {
		// The variant's score to win (a round's, in a round mode): the announcer's halfway, nearing
		// victory and lead calls read it.
		result["score_to_win"] = score
	}
	if seconds, ok := contextRegulationSeconds(declared, payload); ok {
		result["regulation_seconds"] = seconds
	}
	return result, nil
}

// contextScoreTimelineKinds is LevelUp's regulation.toml [score_timeline] table on the DECLARED
// mode (build.StoredDeclaration), not on words of the variant name: "hidden" = the frag score is
// already read above, "events" = the points are few and the instants carry the information. A
// mode absent here keeps the client default ("curve", which LevelUp emits by absence).
var contextScoreTimelineKinds = map[string]string{
	decfilm.ModeSlayer: "hidden",
	decfilm.ModeCTF:    "events", decfilm.ModeKOTH: "events", decfilm.ModeAssault: "events",
}

// contextScoreTimelineKind stamps the header field from the declared mode; an undeclared mode
// or one without a kind keeps the field absent: the client default.
func contextScoreTimelineKind(header contextJSON, mode string) {
	if kind, ok := contextScoreTimelineKinds[mode]; ok {
		header["score_timeline_kind"] = kind
	}
}

// regulationSlackSeconds: how far past its declared limit and overtime a match may run and
// still be played on that clock (the end of the last kill, the result screen).
const regulationSlackSeconds = 30

// contextRegulationSeconds is the match clock the variant DECLARES: its film variant's round
// time limit (build.Declaration.RoundSeconds), where that limit is the match's clock. Not on a
// rounds match (One Flag 240 s and Oddball 300 s are per round), not on King of the Hill (it
// declares 300 s and its seven cached matches ran 9 to 13 min), and not on a match that ran past
// the limit and its declared overtime. It was LevelUp's regulation.toml name list (720 s on ten
// variant names). ok=false keeps the field out of the header.
func contextRegulationSeconds(d build.Declaration, payload map[string]any) (int, bool) {
	limit, overtime, ok := d.RoundSeconds()
	if !ok || d.Mode.Mode == decfilm.ModeKOTH || contextRoundsPlayed(payload) >= 2 {
		return 0, false
	}
	if played, ok := contextPlayableSeconds(payload); ok && played > float64(limit+overtime+regulationSlackSeconds) {
		return 0, false
	}
	return limit, true
}

// contextRoundsPlayed is the most rounds any team's stats count (won + lost + tied).
func contextRoundsPlayed(payload map[string]any) int {
	most := 0
	for _, team := range array(payload["Teams"]) {
		core := object(object(object(team)["Stats"])["CoreStats"])
		n := 0
		for _, k := range []string{"RoundsWon", "RoundsLost", "RoundsTied"} {
			if v, ok := core[k].(float64); ok {
				n += int(v)
			}
		}
		most = max(most, n)
	}
	return most
}

// contextPlayableSeconds reads MatchInfo.PlayableDuration (ISO 8601).
func contextPlayableSeconds(payload map[string]any) (float64, bool) {
	m := isoDuration.FindStringSubmatch(textValue(object(payload["MatchInfo"])["PlayableDuration"]))
	if m == nil {
		return 0, false
	}
	hours, _ := strconv.ParseFloat(m[1], 64)
	minutes, _ := strconv.ParseFloat(m[2], 64)
	seconds, _ := strconv.ParseFloat(m[3], 64)
	return hours*3600 + minutes*60 + seconds, true
}
func contextRows(meta store.Match, stats build.Stats, payload map[string]any, xuid string) []contextJSON {
	players := stats.Players
	if len(players) == 0 {
		for _, p := range meta.Players {
			players = append(players, build.StatsPlayer{Name: p.Name, XUID: p.XUID, TeamID: p.TeamID})
		}
	}
	rows := make([]contextJSON, 0, len(players))
	for _, p := range players {
		row := contextJSON{"xuid": p.XUID, "gamertag": p.Name, "team_side": fmt.Sprintf("t%d", p.TeamID), "is_me": xuid != "" && xuid == p.XUID}
		for _, roster := range meta.Players {
			if roster.XUID == p.XUID {
				if row["gamertag"] == "" {
					row["gamertag"] = roster.Name
				}
				if roster.IsBot {
					row["is_bot"] = true
				}
				break
			}
		}
		if len(stats.Players) > 0 {
			row["kills"], row["deaths"], row["assists"] = p.Kills, p.Deaths, p.Assists
		}
		fillFullRow(row, payload, p.XUID)
		rows = append(rows, row)
	}
	return rows
}

func object(v any) map[string]any { m, _ := v.(map[string]any); return m }
func array(v any) []any           { a, _ := v.([]any); return a }
func textValue(v any) string      { s, _ := v.(string); return s }
func fillFullRow(row contextJSON, payload map[string]any, xuid string) {
	for _, value := range array(payload["Players"]) {
		p := object(value)
		if strings.TrimSuffix(strings.TrimPrefix(textValue(p["PlayerId"]), "xuid("), ")") != xuid {
			continue
		}
		if v, ok := p["Rank"]; ok {
			row["rank"] = v
		}
		if code, ok := p["Outcome"].(float64); ok {
			if outcome := map[int]string{1: "tie", 2: "win", 3: "loss", 4: "dnf"}[int(code)]; outcome != "" {
				row["outcome"] = outcome
			}
		}
		participation := object(p["ParticipationInfo"])
		for source, dest := range map[string]string{"JoinedInProgress": "joined_in_progress", "LeftInProgress": "left_in_progress", "FirstJoinedTime": "first_joined_time", "LastLeaveTime": "last_leave_time"} {
			if v, ok := participation[source]; ok && v != nil {
				if source == "FirstJoinedTime" || source == "LastLeaveTime" {
					if t, err := time.Parse(time.RFC3339Nano, textValue(v)); err == nil {
						v = t.UTC().Format(time.RFC3339)
					}
				}
				row[dest] = v
			}
		}
		for _, team := range array(p["PlayerTeamStats"]) {
			bundle := object(object(team)["Stats"])
			core := object(bundle["CoreStats"])
			if core == nil {
				continue
			}
			fillContextObjective(row, bundle)
			fillContextMedals(row, core)
			if seconds, ok := contextDuration(textValue(core["AverageLifeDuration"])); ok {
				row["avg_life_seconds"] = int64(seconds)
			}
			for source, dest := range map[string]string{"PersonalScore": "score", "KDA": "kda", "Accuracy": "accuracy", "DamageDealt": "damage_dealt", "DamageTaken": "damage_taken", "ShotsFired": "shots_fired", "ShotsHit": "shots_hit", "HeadshotKills": "headshot_kills", "MaxKillingSpree": "max_killing_spree", "GrenadeKills": "grenade_kills", "MeleeKills": "melee_kills", "PowerWeaponKills": "power_weapon_kills"} {
				if v, ok := core[source]; ok && v != nil {
					row[dest] = v
				}
			}
			break
		}
		break
	}
}

func contextHeader(meta store.Match, stats build.Stats, payload map[string]any, xuid string) contextJSON {
	h := contextJSON{"match_id": meta.MatchID, "start_time_label": "", "outcome_color": "#94a3b8", "had_bot_teammate": false, "map_ui": meta.MapName, "mode_ui": stats.GameVariantName, "playlist_label": "", "is_ranked": false, "replay_available": true}
	mode, category := contextMode(stats.GameVariantName)
	if mode != "" {
		h["mode_ui"], h["mode_category"] = mode, category
	}
	if meta.MapAssetID != "" {
		h["map_id"] = meta.MapAssetID
		// LevelUp apps/go-api/internal/games/halo_infinite/adapter_asset_urls.go.
		h["waypoint_url"] = "https://www.halowaypoint.com/halo-infinite/matches/" + meta.MatchID
	}
	// LevelUp reads the ranked signal from the pair name; the standalone keeps its own
	// fallback (the skill file) in contextCached, which also covers matches whose pair
	// name is unreadable.
	if category == "Ranked" {
		h["is_ranked"] = true
	}
	contextScore(h, stats, payload, xuid)
	info := object(payload["MatchInfo"])
	if start := textValue(info["StartTime"]); start != "" {
		h["start_time"] = start
		if t, err := time.Parse(time.RFC3339Nano, start); err == nil {
			h["start_time_label"] = t.Local().Format("02 Jan 2006, 15:04")
		}
	}
	if name := textValue(object(info["Playlist"])["PublicName"]); name != "" {
		h["playlist_label"] = contextPlaylistLabel(name)
	}
	return h
}

// contextOutcome reads the header outcome for the viewing player (xuid) from the raw API
// payload. xuid empty means "any participant", so a plain viewer without an account still
// gets a result (the document names the teams, the API names the outcome); a given xuid
// narrows to that player's own line. The default header keeps the neutral color the
// builder set (no outcome read = no claim).
func contextOutcome(h contextJSON, payload map[string]any, xuid string) {
	for _, value := range array(payload["Players"]) {
		p := object(value)
		if xuid != "" && textValue(p["PlayerId"]) != "xuid("+xuid+")" {
			continue
		}
		code, _ := p["Outcome"].(float64)
		switch int(code) {
		case 1:
			h["outcome_code"], h["outcome"], h["outcome_color"], h["outcome_color_token"] = 1, "tie", "#8b5cf6", "outcome-draw"
		case 2:
			h["outcome_code"], h["outcome"], h["outcome_color"], h["outcome_color_token"] = 2, "win", "#22c55e", "outcome-win"
		case 3:
			h["outcome_code"], h["outcome"], h["outcome_color"], h["outcome_color_token"] = 3, "loss", "#ef4444", "outcome-loss"
		case 4:
			h["outcome_code"], h["outcome"], h["outcome_color"], h["outcome_color_token"] = 4, "dnf", "#8b5cf6", "outcome-dnf"
		}
		break
	}
}

// contextPlaylistPrefixes are matchmaking category prefixes that can head a playlist
// name, stripped for display (LevelUp internal/analysis/playlist_label.go). "ranked"
// is deliberately NOT in the list: it carries the ranked signal.
var contextPlaylistPrefixes = []string{
	"super husky raid", "super fiesta", "husky raid", "castle wars",
	"arena", "btb", "fiesta", "firefight", "gruntpocalypse",
	"tactical", "assault", "community",
}

// contextPlaylistLabel strips a leading category prefix ("Arena : X" -> "X") and
// capitalizes the first rune of the rest. No known prefix, or the playlist IS the
// category ("Fiesta"), returns the trimmed name unchanged.
func contextPlaylistLabel(name string) string {
	trimmed := strings.TrimSpace(name)
	low := strings.ToLower(trimmed)
	for _, p := range contextPlaylistPrefixes {
		if !strings.HasPrefix(low, p+" ") {
			continue
		}
		rest := strings.TrimSpace(strings.TrimLeft(trimmed[len(p):], " :"))
		if rest == "" {
			return trimmed
		}
		for _, r := range rest {
			return string(unicode.ToUpper(r)) + rest[len(string(r)):]
		}
	}
	return trimmed
}

func contextDocumentEvents(film *contextFilm, rows []contextJSON, t0 int64) ([]contextJSON, error) {
	events := []contextJSON{}
	doc, err := film.document()
	if errors.Is(err, store.ErrNotFound) {
		return events, nil
	}
	if err != nil {
		return nil, err
	}
	names := map[string]string{}
	teams := map[string]int{}
	for _, row := range rows {
		xuid := textValue(row["xuid"])
		names[xuid] = textValue(row["gamertag"])
		if team, err := strconv.Atoi(strings.TrimPrefix(textValue(row["team_side"]), "t")); err == nil {
			teams[xuid] = team
		}
	}
	bots := map[string]string{}
	for _, r := range doc.Roster {
		if r.Bid != "" {
			bots[r.Bid] = strings.TrimSuffix(r.Name, " [bot]")
		}
	}
	for _, kill := range doc.KillCauses {
		// A kill dated before T0 is kept with its negative match time (docs/EVENT-DROPS.md, C1).
		event := contextJSON{"event_type": "kill", "event_time_ms": int64(kill.FeedMs) - t0, "actor_xuid": kill.Killer}
		if int64(kill.FeedMs) < t0 {
			event["before_t0"] = true
		}
		fromFeed := strings.HasPrefix(kill.Source, "feed")
		if kill.Source != "" && !fromFeed {
			// Not the kill feed: a film whose kill feed is missing, read from its counters and
			// lives instead (replay.KillCause.Source). An empty killer is a death nobody is
			// credited with, never a guess. "feed" and "feed+damage" are kills the feed credits
			// whose cause was not read with them: they say nothing against the feed.
			event["kill_source"] = kill.Source
		}
		if kill.Killer == "" {
			event["actor_unknown"] = true
		}
		if name, ok := bots[kill.Killer]; ok {
			event["actor_bot"] = true
			event["actor_gamertag"] = name
		}
		if name, ok := bots[kill.Victim]; ok {
			event["victim_xuid"] = kill.Victim
			event["victim_gamertag"] = name
			event["victim_bot"] = true
			if kill.Category != "" {
				event["headshot"] = kill.Category == "Headshot"
			}
			events = append(events, event)
			continue
		}
		if name := names[kill.Killer]; name != "" {
			event["actor_gamertag"] = name
		}
		if team, ok := teams[kill.Killer]; ok {
			event["actor_team_id"] = team
		}
		if kill.Victim != "" {
			event["victim_xuid"] = kill.Victim
			if name := names[kill.Victim]; name != "" {
				event["victim_gamertag"] = name
			}
			if team, ok := teams[kill.Victim]; ok {
				event["victim_team_id"] = team
			}
		} else if fromFeed {
			// The feed's credit alone: a missing victim is one it did not name, bot or not.
			event["victim_unread"] = true
		} else {
			// killsource writes no xuid for a bot victim (replay.KillCause.Victim).
			event["victim_bot"] = true
		}
		if kill.Category != "" {
			event["headshot"] = kill.Category == "Headshot"
		}
		events = append(events, event)
	}
	if err := decorateContextKills(film, events, rows, t0); err != nil {
		return nil, err
	}
	return events, nil
}

var isoDuration = regexp.MustCompile(`^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$`)

func contextTiming(header contextJSON, payload map[string]any, t0 int64) {
	info := object(payload["MatchInfo"])
	duration := textValue(info["Duration"])
	if duration == "" {
		duration = textValue(info["PlayableDuration"])
		t0 = 0
	}
	m := isoDuration.FindStringSubmatch(duration)
	if m == nil {
		return
	}
	hours, _ := strconv.ParseFloat(m[1], 64)
	minutes, _ := strconv.ParseFloat(m[2], 64)
	seconds, _ := strconv.ParseFloat(m[3], 64)
	value := int64(hours*3600+minutes*60+seconds) - t0/1000
	if value < 0 {
		value = 0
	}
	header["playable_duration_seconds"] = value
}

func contextT0(payload map[string]any) int64 {
	start, err := time.Parse(time.RFC3339Nano, textValue(object(payload["MatchInfo"])["StartTime"]))
	if err != nil {
		return 0
	}
	var joins []int64
	for _, v := range array(payload["Players"]) {
		p := object(v)
		info := object(p["ParticipationInfo"])
		if !strings.HasPrefix(textValue(p["PlayerId"]), "xuid(") || info["PresentAtBeginning"] != true {
			continue
		}
		joined, e := time.Parse(time.RFC3339Nano, textValue(info["FirstJoinedTime"]))
		if e == nil {
			joins = append(joins, joined.UnixMilli())
		}
	}
	if len(joins) == 0 {
		return 0
	}
	sort.Slice(joins, func(i, j int) bool { return joins[i] < joins[j] })
	v := joins[0]
	if joins[len(joins)-1]-v > 2000 {
		v = joins[len(joins)/2]
		if len(joins)%2 == 0 {
			v = (v + joins[len(joins)/2-1]) / 2
		}
	}
	t0 := v - start.UnixMilli()
	if t0 < 0 || t0 > 120000 {
		return 0
	}
	return t0
}
