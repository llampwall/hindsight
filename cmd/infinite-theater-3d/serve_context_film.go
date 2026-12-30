// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"

	"github.com/JGtm/halo-infinite-film-decoder/highlightevent"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// contextFilm is a match's document as the context reads it: opened once for the kickoff and the kills, and
// not at all when the caller has it decoded (contextFilmOf).
type contextFilm struct {
	root *store.Root
	id   string
	// full is the decoded document a caller handed over; nil: read from the store.
	full *replay.ReplayDocument
	doc  *contextDocument
	err  error
}

// contextFilmOf is the film of a document already decoded, stored or enriched: enrichDocument writes none of
// the fields the context reads (T0FilmMs, KillCauses, Roster, and newKillWeapons' clock, tracks, shots and loadouts).
func contextFilmOf(root *store.Root, id string, doc *replay.ReplayDocument) *contextFilm {
	return &contextFilm{root: root, id: id, full: doc,
		doc: &contextDocument{T0FilmMS: doc.T0FilmMs, KillCauses: doc.KillCauses, Roster: doc.Roster}}
}

// document is what the context reads of the document; the error is the store's or the decode's, kept.
func (f *contextFilm) document() (*contextDocument, error) {
	if f.doc != nil || f.err != nil {
		return f.doc, f.err
	}
	raw, err := f.root.LoadReplay(f.id)
	if err == nil {
		raw, err = gunzipBytes(raw)
	}
	doc := &contextDocument{}
	if err == nil {
		err = json.Unmarshal(raw, doc)
	}
	if err != nil {
		f.err = err
		return nil, err
	}
	f.doc = doc
	return doc, nil
}

// t0 is the kickoff the film itself gives; false when it has none or cannot be read.
func (f *contextFilm) t0() (int64, bool) {
	doc, err := f.document()
	if err != nil || doc.T0FilmMS == nil {
		return 0, false
	}
	return *doc.T0FilmMS, true
}

func contextSidecarEvents(root *store.Root, id string, rows []contextJSON, t0 int64) ([]contextJSON, bool, error) {
	raw, err := os.ReadFile(variantPath(root, id, "events.json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	var source []highlightevent.HighlightEvent
	if err := json.Unmarshal(raw, &source); err != nil {
		return nil, false, err
	}
	if source == nil {
		return nil, false, nil
	}
	sort.SliceStable(source, func(i, j int) bool { return source[i].TimeMS < source[j].TimeMS })
	events := make([]contextJSON, 0, len(source))
	for _, e := range source {
		// An event the film dates before T0 is still an event of the film (T0 can be read late, and
		// the document starts at its own origin, before T0): it keeps its negative match time and
		// says so, never dropped (docs/EVENT-DROPS.md, C1).
		tm := int64(e.TimeMS) - t0
		xuid := strconv.FormatUint(e.XUID, 10)
		event := contextJSON{"event_type": e.EventType, "event_time_ms": tm, "actor_xuid": xuid}
		if tm < 0 {
			event["before_t0"] = true
		}
		for _, row := range rows {
			if textValue(row["xuid"]) == xuid {
				if team, err := strconv.Atoi(strings.TrimPrefix(textValue(row["team_side"]), "t")); err == nil {
					event["actor_team_id"] = team
				}
				if name := textValue(row["gamertag"]); name != "" {
					event["actor_gamertag"] = name
				}
				break
			}
		}
		switch e.EventType {
		case "medal":
			// A medal whose film code the name table does not hold is still a medal the film
			// awarded: it gets a name that says what is unknown, never a silent drop (C2).
			if name, ok := build.MedalName(e.TypeHint, e.MedalType); ok {
				event["medal_name"] = name
			} else {
				event["medal_name"] = unknownMedalName(e.TypeHint, e.MedalType)
				event["medal_unknown"] = true
			}
			event["medal_code"] = []int{e.TypeHint, e.MedalType}
		case "mode":
			// The film's mode events (type hint 10) are not decoded further: their code is kept so
			// the ledger can list them (C4).
			event["mode_code"] = e.MedalType
		}
		events = append(events, event)
	}
	return events, true, nil
}

// unknownMedalName names a medal whose film code (type hint, medal type) is not in the name table.
func unknownMedalName(typeHint, medalType int) string {
	return fmt.Sprintf("Medal %d/%d", typeHint, medalType)
}

// fillKillVictims names the victim of each film kill that the kill causes did not join (C3).
//
// The kill highlight carries only its killer; the victim comes from the document's kill causes,
// joined on (killer, instant). A kill the killsource decode missed has no cause, but the film wrote
// its victim's death highlight at the same instant: that death names the victim. A death already
// named by another kill at that instant is not reused; when several kills of one instant lack a
// victim and as many deaths are free, they pair in order and say the pairing was by order.
// `caused` says whether a kill was joined to a cause: a joined cause without a victim is a bot
// victim (killsource writes no xuid for a bot), flagged as such and not filled from a death.
func fillKillVictims(events []contextJSON, caused map[int]bool, rows []contextJSON) {
	names := map[string]string{}
	teams := map[string]int{}
	for _, row := range rows {
		xuid := textValue(row["xuid"])
		names[xuid] = textValue(row["gamertag"])
		if team, err := strconv.Atoi(strings.TrimPrefix(textValue(row["team_side"]), "t")); err == nil {
			teams[xuid] = team
		}
	}
	type instant struct {
		missing []int
		deaths  []string
		named   map[string]bool
	}
	at := map[int64]*instant{}
	get := func(ms int64) *instant {
		if at[ms] == nil {
			at[ms] = &instant{named: map[string]bool{}}
		}
		return at[ms]
	}
	for i, e := range events {
		ms, _ := e["event_time_ms"].(int64)
		switch e["event_type"] {
		case "kill":
			if v := textValue(e["victim_xuid"]); v != "" {
				get(ms).named[v] = true
			} else if caused[i] {
				e["victim_bot"] = true
			} else {
				get(ms).missing = append(get(ms).missing, i)
			}
		case "death":
			get(ms).deaths = append(get(ms).deaths, textValue(e["actor_xuid"]))
		}
	}
	for _, in := range at {
		var free []string
		for _, d := range in.deaths {
			if !in.named[d] {
				free = append(free, d)
			}
		}
		for _, ki := range in.missing {
			e := events[ki]
			var victim string
			for k, d := range free {
				if d != "" && d != textValue(e["actor_xuid"]) {
					victim = d
					free[k] = ""
					break
				}
			}
			if victim == "" {
				e["victim_unread"] = true
				continue
			}
			e["victim_xuid"] = victim
			e["victim_source"] = "death_event"
			if len(in.missing) > 1 {
				e["victim_source"] = "death_event_by_order"
			}
			if name := names[victim]; name != "" {
				e["victim_gamertag"] = name
			}
			if team, ok := teams[victim]; ok {
				e["victim_team_id"] = team
			}
		}
	}
}

// countedKills says whether the document's kills were read from the film's counters and lives (a
// imported film: every kill has a `kill_source`), not from a kill feed.
func countedKills(kills []contextJSON) bool {
	for _, k := range kills {
		if textValue(k["kill_source"]) == "" {
			return false
		}
	}
	return len(kills) > 0
}

// withCountedKills makes the document's counted kills the match's kill list. The film's highlights
// of an imported film hold only the human players' own kills, at instants that do not meet the counters'
// (f7be739d: 40 highlight kills, none joined, against 331 counted deaths), so a kill list taken from
// them drops every bot's kill and names no victim. The highlights' other events (deaths, medals)
// stay, and the list is ordered by time.
func withCountedKills(events, kills []contextJSON) []contextJSON {
	out := make([]contextJSON, 0, len(events)+len(kills))
	for _, e := range events {
		if e["event_type"] != "kill" {
			out = append(out, e)
		}
	}
	out = append(out, kills...)
	sort.SliceStable(out, func(i, j int) bool {
		a, _ := out[i]["event_time_ms"].(int64)
		b, _ := out[j]["event_time_ms"].(int64)
		return a < b
	})
	return out
}

func contextEvents(film *contextFilm, rows []contextJSON, t0 int64) ([]contextJSON, error) {
	events, found, err := contextSidecarEvents(film.root, film.id, rows, t0)
	if err != nil {
		return nil, err
	}
	if !found {
		return contextDocumentEvents(film, rows, t0)
	}
	kills, err := contextDocumentEvents(film, rows, t0)
	if err != nil {
		return nil, err
	}
	if countedKills(kills) {
		events = withCountedKills(events, kills)
		if err := decorateContextKills(film, events, rows, t0); err != nil {
			return nil, err
		}
		return events, nil
	}
	byKey := make(map[contextKillKey]contextJSON)
	for _, kill := range kills {
		byKey[contextKillKey{textValue(kill["actor_xuid"]), kill["event_time_ms"].(int64)}] = kill
	}
	caused := map[int]bool{}
	for i, event := range events {
		if event["event_type"] != "kill" {
			continue
		}
		key := contextKillKey{textValue(event["actor_xuid"]), event["event_time_ms"].(int64)}
		cause, ok := byKey[key]
		caused[i] = ok && cause["victim_unread"] != true
		for k, v := range cause {
			if k != "event_type" && k != "event_time_ms" && k != "actor_xuid" && k != "victim_unread" {
				event[k] = v
			}
		}
	}
	fillKillVictims(events, caused, rows)
	if err := decorateContextKills(film, events, rows, t0); err != nil {
		return nil, err
	}
	return events, nil
}
