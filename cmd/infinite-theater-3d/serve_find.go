// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_find.go — ONE FIND ACROSS EVERY MATCH: GET /api/find answers which copied matches hold a
// map, a mode, an arena or Big Team Battle format, a weapon used in kills, a medal, an event kind
// or a player.
//
//	GET /api/find?map=&mode=&arena=&weapon=&medal=&kind=&player=&limit=
//
// Every filter is case-insensitive and a comma list means "any of". A copied match answers with
// the facts that matched (the player, the BR75 kill count, the medal). A find that names its
// matches (id=, the roster move) reads those folders alone: no store listing, no other summary.
//
// THE SUMMARY reads the small files of a match folder only, never the replay document:
// match.json (map, roster, teams), stats.json (the variant name), stats-full.json (start time,
// playlist), kill-details.json (the weapon of each kill, with its display label) and events.json
// (medals and the highlight event kinds), each read as this decoder revision's file when one exists (variantPath). It is
// cached per match, keyed by those files' sizes and modification times plus findIndexRevision
// (the builder's own revision, never the app build).
//
// BRIGHTNESS is not answered: the server holds no per-map lighting value (grade or exposure) in
// any file this index reads, and a hand table is not game data.

import (
	"cmp"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/JGtm/halo-infinite-film-decoder/highlightevent"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// findIndexRevision is the summary builder's revision: bump it when findSummaryOf changes what it
// reads or how, so every cached summary is derived again.
const findIndexRevision = 2

// findDefaultLimit and findMaxLimit bound each list of the answer.
const (
	findDefaultLimit = 20
	findMaxLimit     = 500
)

// findPlayer is one player of a summary.
type findPlayer struct {
	Gamertag string `json:"gamertag"`
	XUID     string `json:"xuid,omitempty"`
	Team     int    `json:"team"`
	Bot      bool   `json:"bot,omitempty"`
	// GamertagLen is the gamertag's length in characters (name plate and scoreboard fitting).
	GamertagLen int `json:"gamertagLen"`
}

// findWeapon is one weapon used in kills, with its kill count.
type findWeapon struct {
	Key   string `json:"key,omitempty"`
	Name  string `json:"name,omitempty"` // the kill decode's display label, when it names one
	Kills int    `json:"kills"`
}

// findSummary is one copied match's facts, from its small files.
type findSummary struct {
	MatchID    string         `json:"matchId"`
	Map        string         `json:"map"`
	MapAssetID string         `json:"mapAssetId,omitempty"`
	Mode       string         `json:"mode,omitempty"`
	Playlist   string         `json:"playlist,omitempty"`
	Format     string         `json:"format"` // "arena" or "btb"
	Date       string         `json:"date,omitempty"`
	DurationMs int            `json:"durationMs,omitempty"`
	Players    []findPlayer   `json:"players"`
	Weapons    []findWeapon   `json:"weapons,omitempty"`
	Medals     map[string]int `json:"medals,omitempty"`
	// Kinds counts the highlight events by type (kill, death, medal, mode) and `killDetail` rows.
	Kinds map[string]int `json:"kinds,omitempty"`
	// Decoded says whether this decoder revision's replay document is on disk (the ledger then
	// answers without a decode).
	Decoded bool `json:"decoded"`
	// DocRevision is the stored document's schemaVersion (0: none, or unreadable); behind the
	// response's revision, the first ledger ask re-decodes the film.
	DocRevision int `json:"docRevision,omitempty"`
}

// findFormat is a match's format: "btb" when its playlist names Big Team Battle or it has more
// than 8 players, else "arena" (INFERRED rule: the arena playlists are 4v4).
func findFormat(playlist, mode string, players int) string {
	if strings.Contains(strings.ToLower(playlist+" "+mode), "big team") || players > 8 {
		return "btb"
	}
	return "arena"
}

// findFiles are the small files a summary reads (derived ones resolved per decoder revision).
var findFiles = []string{"match.json", "stats.json", "stats-full.json", "kill-details.json", "events.json", "replay.json.gz"}

// findKey is a summary's cache key: the builder revision plus each file's path, size and time.
func findKey(root *store.Root, id string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "r%d", findIndexRevision)
	for _, name := range findFiles {
		p := variantPath(root, id, name)
		if st, err := os.Stat(p); err == nil {
			fmt.Fprintf(&b, "|%s:%d:%d", filepath.Base(p), st.Size(), st.ModTime().UnixNano())
		} else {
			fmt.Fprintf(&b, "|%s:-", name)
		}
	}
	return b.String()
}

// findCache holds the summaries, each under its key.
type findCache struct {
	mu      sync.Mutex
	matches map[string]findCached
}

type findCached struct {
	key string
	s   findSummary
}

var findIndex = &findCache{matches: map[string]findCached{}}

// summary answers id's summary, derived again when its key moved.
func (c *findCache) summary(root *store.Root, id string) findSummary {
	key := findKey(root, id)
	c.mu.Lock()
	hit, ok := c.matches[id]
	c.mu.Unlock()
	if ok && hit.key == key {
		return hit.s
	}
	s := findSummaryOf(root, id)
	c.mu.Lock()
	c.matches[id] = findCached{key, s}
	c.mu.Unlock()
	return s
}

// findSummaryBuilt, when set (tests only), is told each summary findSummaryOf derives.
var findSummaryBuilt func(id string)

// findSummaryOf reads one match's small files. A file that is missing or unreadable leaves its
// facts out; the summary never fails.
func findSummaryOf(root *store.Root, id string) findSummary {
	if findSummaryBuilt != nil {
		findSummaryBuilt(id)
	}
	s := findSummary{MatchID: id, Players: []findPlayer{}}
	readJSON := func(name string, v any) bool {
		raw, err := os.ReadFile(variantPath(root, id, name))
		return err == nil && json.Unmarshal(raw, v) == nil
	}
	if meta, err := root.MatchMeta(id); err == nil {
		s.Map, s.MapAssetID, s.DurationMs = meta.MapName, meta.MapAssetID, meta.DurationMS
		for _, p := range meta.Players {
			s.Players = append(s.Players, findPlayer{Gamertag: p.Name, XUID: p.XUID, Team: p.TeamID, Bot: p.IsBot, GamertagLen: len([]rune(p.Name))})
		}
	}
	var stats struct {
		GameVariantName string `json:"gameVariantName"`
		MapName         string `json:"mapName"`
	}
	if readJSON("stats.json", &stats) {
		s.Mode = stats.GameVariantName
		if s.Map == "" {
			s.Map = stats.MapName
		}
	}
	var full struct {
		MatchInfo struct {
			StartTime string `json:"StartTime"`
			Playlist  *struct {
				PublicName string `json:"PublicName"`
			} `json:"Playlist"`
		} `json:"MatchInfo"`
	}
	if readJSON("stats-full.json", &full) {
		s.Date = full.MatchInfo.StartTime
		if pl := full.MatchInfo.Playlist; pl != nil {
			s.Playlist = contextPlaylistLabel(pl.PublicName)
		}
	}
	if s.Date == "" {
		if meta, err := root.MatchMeta(id); err == nil {
			s.Date = meta.ImportedAt
		}
	}
	var kills []struct {
		Key   string `json:"weapon_key"`
		Label string `json:"weapon_label"`
	}
	if readJSON("kill-details.json", &kills) {
		byKey := map[string]*findWeapon{}
		for _, k := range kills {
			id := k.Key + "|" + k.Label
			if k.Key == "" && k.Label == "" {
				continue
			}
			w := byKey[id]
			if w == nil {
				w = &findWeapon{Key: k.Key, Name: k.Label}
				byKey[id] = w
			}
			w.Kills++
		}
		for _, w := range byKey {
			s.Weapons = append(s.Weapons, *w)
		}
		slices.SortFunc(s.Weapons, func(a, b findWeapon) int { return cmp.Or(cmp.Compare(b.Kills, a.Kills), cmp.Compare(a.Key, b.Key)) })
		if len(kills) > 0 {
			s.Kinds = map[string]int{"killDetail": len(kills)}
		}
	}
	var events []highlightevent.HighlightEvent
	if readJSON("events.json", &events) {
		for _, e := range events {
			if s.Kinds == nil {
				s.Kinds = map[string]int{}
			}
			s.Kinds[e.EventType]++
			if e.EventType != "medal" {
				continue
			}
			name, ok := build.MedalName(e.TypeHint, e.MedalType)
			if !ok {
				name = unknownMedalName(e.TypeHint, e.MedalType)
			}
			if s.Medals == nil {
				s.Medals = map[string]int{}
			}
			s.Medals[name]++
		}
	}
	if p, err := root.MatchReplayPath(id); err == nil {
		_, err := os.Stat(p)
		s.Decoded = err == nil
	}
	if sv, ok := storedReplaySchemaVersion(root, id); ok {
		s.DocRevision = sv
	}
	s.Format = findFormat(s.Playlist, s.Mode, len(s.Players))
	return s
}

// findQuery is the request's filters.
type findQuery struct {
	// ids (`id=`) names matches; their rows then carry the whole summary (the roster move).
	ids                                          []string
	// named is the id= words as written (trimmed): the folders a named find reads directly.
	named                                        []string
	maps, modes, weapons, medals, kinds, players []string
	format                                       string // "", "arena" or "btb"
	limit                                        int
}

// findFold is the comparison key of a filter word or a fact: lower case, letters and digits only.
func findFold(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r > 127 {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func findQueryOf(r *http.Request) (findQuery, error) {
	q := r.URL.Query()
	list := func(name string) []string {
		var out []string
		for _, v := range strings.Split(q.Get(name), ",") {
			if v = findFold(v); v != "" {
				out = append(out, v)
			}
		}
		return out
	}
	f := findQuery{ids: list("id"), maps: list("map"), modes: list("mode"), weapons: list("weapon"), medals: list("medal"),
		kinds: list("kind"), players: list("player"), limit: findDefaultLimit}
	for _, v := range strings.Split(q.Get("id"), ",") {
		if v = strings.TrimSpace(v); v != "" {
			f.named = append(f.named, v)
		}
	}
	if q.Has("arena") {
		switch strings.ToLower(strings.TrimSpace(q.Get("arena"))) {
		case "", "1", "true", "yes", "arena":
			f.format = "arena"
		case "0", "false", "no", "btb":
			f.format = "btb"
		default:
			return f, fmt.Errorf("arena=%s: use arena (or true) or btb (or false)", q.Get("arena"))
		}
	}
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > findMaxLimit {
			return f, fmt.Errorf("limit=%s: 1 to %d", v, findMaxLimit)
		}
		f.limit = n
	}
	return f, nil
}

// anyIn says whether any filter word is a substring of the folded fact.
func anyIn(words []string, fact string) bool {
	k := findFold(fact)
	if k == "" {
		return false
	}
	for _, w := range words {
		if strings.Contains(k, w) {
			return true
		}
	}
	return false
}

// findMatched is what matched one summary, per filter (absent: the filter was not asked).
type findMatched struct {
	Map     string         `json:"map,omitempty"`
	Mode    string         `json:"mode,omitempty"`
	Format  string         `json:"format,omitempty"`
	Players []findPlayer   `json:"players,omitempty"` // the players the player filter matched
	Weapons []findWeapon   `json:"weapons,omitempty"`
	Medals  map[string]int `json:"medals,omitempty"`
	Kinds   map[string]int `json:"kinds,omitempty"`
}

// match says whether s passes every filter, and what matched.
func (f findQuery) match(s findSummary) (findMatched, bool) {
	var m findMatched
	if len(f.ids) > 0 && !slices.Contains(f.ids, findFold(s.MatchID)) {
		return m, false
	}
	if len(f.maps) > 0 {
		if !anyIn(f.maps, s.Map) && !anyIn(f.maps, s.MapAssetID) {
			return m, false
		}
		m.Map = s.Map
	}
	if len(f.modes) > 0 {
		if !anyIn(f.modes, s.Mode) && !anyIn(f.modes, s.Playlist) {
			return m, false
		}
		m.Mode = cmp.Or(s.Mode, s.Playlist)
	}
	if f.format != "" {
		if s.Format != f.format {
			return m, false
		}
		m.Format = s.Format
	}
	if len(f.players) > 0 {
		for _, p := range s.Players {
			if anyIn(f.players, p.Gamertag) || slices.Contains(f.players, findFold(p.XUID)) {
				m.Players = append(m.Players, p)
			}
		}
		if len(m.Players) == 0 {
			return m, false
		}
	}
	if len(f.weapons) > 0 {
		for _, w := range s.Weapons {
			if anyIn(f.weapons, w.Key) || anyIn(f.weapons, w.Name) {
				m.Weapons = append(m.Weapons, w)
			}
		}
		if len(m.Weapons) == 0 {
			return m, false
		}
	}
	if len(f.medals) > 0 {
		for name, n := range s.Medals {
			if anyIn(f.medals, name) {
				if m.Medals == nil {
					m.Medals = map[string]int{}
				}
				m.Medals[name] = n
			}
		}
		if len(m.Medals) == 0 {
			return m, false
		}
	}
	if len(f.kinds) > 0 {
		for kind, n := range s.Kinds {
			if slices.Contains(f.kinds, findFold(kind)) {
				if m.Kinds == nil {
					m.Kinds = map[string]int{}
				}
				m.Kinds[kind] = n
			}
		}
		if len(m.Kinds) == 0 {
			return m, false
		}
	}
	return m, true
}

// findRow is one matching copied match.
type findRow struct {
	MatchID  string `json:"matchId"`
	Map      string `json:"map"`
	Mode     string `json:"mode,omitempty"`
	Playlist string `json:"playlist,omitempty"`
	Format   string `json:"format"`
	Date     string `json:"date,omitempty"`
	Decoded  bool   `json:"decoded"`
	// DocRevision is the stored document's revision (findSummary.DocRevision).
	DocRevision int         `json:"docRevision,omitempty"`
	Matched     findMatched `json:"matched"`
	// Summary is the match's whole summary, when the query named it by id.
	Summary *findSummary `json:"summary,omitempty"`
}

// findResponse is the route's answer.
type findResponse struct {
	Scanned int `json:"scanned"` // copied matches read
	Total   int `json:"total"`   // copied matches that match (before the limit)
	// Revision is the decoder's document revision: a row whose docRevision is behind it is
	// re-decoded on its first ledger ask (minutes, with progress at GET /api/matches/<id>/decode).
	Revision int       `json:"revision"`
	Matches  []findRow `json:"matches"`
	Notes    []string  `json:"notes,omitempty"`
}

// findSummaryKinds are the kinds a summary can hold; a kind outside it is a ledger kind
// (shot, jump, grenade...) that only the replay document answers.
var findSummaryKinds = []string{"kill", "death", "medal", "mode", "killdetail"}

// findListStore is the full find's store listing: the find's one path into the index's locks
// (idx.mu, idx.repair) and index.lock. A seam so a test can hold a listing open.
var findListStore = (*store.Root).ListMatchesNow

// handleFind answers GET /api/find.
func (h serverHandlers) handleFind(w http.ResponseWriter, r *http.Request) {
	f, err := findQueryOf(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if len(f.named) > 0 {
		// A find that names its matches reads those folders alone: no store listing (which can
		// wait on an index repair) and no summary of any other match.
		writeJSON(w, http.StatusOK, findAnswer(h.root, findNamedMatches(h.root, f.named), f))
		return
	}
	ms, progress, err := findListStore(h.root)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	if ms == nil && progress.Total > 0 {
		writeJSON(w, http.StatusAccepted, map[string]any{"indexing": progress})
		return
	}
	writeJSON(w, http.StatusOK, findAnswer(h.root, ms, f))
}

// findNamedCandidates are the folder names a named id is tried as: as written, in lower and upper
// case (a case-sensitive store), then without its dashes and, for a uuid's 32 digits, in the
// dashed uuid form. The id filter compares folded ids (findFold drops the dashes on both sides),
// so a uuid written without its dashes names the same match as with them.
func findNamedCandidates(name string) []string {
	out := []string{name, strings.ToLower(name), strings.ToUpper(name)}
	fold := findFold(name)
	if !store.MatchIDValid(fold) {
		return out
	}
	out = append(out, fold, strings.ToUpper(fold))
	if len(fold) == 32 {
		dashed := fold[0:8] + "-" + fold[8:12] + "-" + fold[12:16] + "-" + fold[16:20] + "-" + fold[20:32]
		out = append(out, dashed, strings.ToUpper(dashed))
	}
	return out
}

// findNamedMatches is each named copied match (a folder with a readable match.json, the index's
// "listed" rule), read from its own folder (findNamedCandidates). A name that is no copied match
// is left out.
func findNamedMatches(root *store.Root, names []string) []store.Match {
	var out []store.Match
	seen := map[string]bool{}
	for _, name := range names {
		for _, id := range findNamedCandidates(name) {
			if !store.MatchIDValid(id) {
				continue
			}
			m, err := root.MatchMeta(id)
			if err != nil || m.MatchID == "" {
				continue
			}
			if !seen[m.MatchID] {
				seen[m.MatchID] = true
				out = append(out, m)
			}
			break
		}
	}
	return out
}

// findAnswer runs the query over the copied matches ms.
func findAnswer(root *store.Root, ms []store.Match, f findQuery) findResponse {
	out := findResponse{Matches: []findRow{}, Revision: replay.SchemaVersion}
	for _, k := range f.kinds {
		if !slices.Contains(findSummaryKinds, k) {
			out.Notes = append(out.Notes, fmt.Sprintf("kind %s is a ledger kind the small files do not hold: ask a match's ledger (events <matchId> kind=%s)", k, k))
		}
	}
	var rows []findRow
	for _, m := range ms {
		if m.MatchID == "" {
			continue
		}
		s := findIndex.summary(root, m.MatchID)
		out.Scanned++
		matched, ok := f.match(s)
		if !ok {
			continue
		}
		row := findRow{MatchID: s.MatchID, Map: s.Map, Mode: s.Mode, Playlist: s.Playlist, Format: s.Format, Date: s.Date, Decoded: s.Decoded, DocRevision: s.DocRevision, Matched: matched}
		if len(f.ids) > 0 {
			whole := s
			row.Summary = &whole
		}
		rows = append(rows, row)
	}
	slices.SortFunc(rows, func(a, b findRow) int { return cmp.Or(cmp.Compare(b.Date, a.Date), cmp.Compare(a.MatchID, b.MatchID)) })
	out.Total = len(rows)
	if len(rows) > f.limit {
		rows = rows[:f.limit]
	}
	if rows != nil {
		out.Matches = rows
	}
	return out
}
