// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_matchlist.go — the list-side half of the match context: the fields a match-select
// row needs (mode, playlist, outcome, score, start time, map image), derived from the same
// stored data the context route reads, without re-reading the film and without failing the
// list when a match's context data is missing.

import (
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// listSummary is one row of GET /api/matches: the stored summary plus the list fields.
// Fields that do not apply are omitted (no context data, no known account, no stored map
// image), never sent as null.
type listSummary struct {
	store.Match
	ModeName     string  `json:"modeName,omitempty"`
	ModeCategory string  `json:"modeCategory,omitempty"`
	PlaylistName string  `json:"playlistName,omitempty"`
	IsRanked     bool    `json:"isRanked,omitempty"`
	StartTime    string  `json:"startTime,omitempty"`
	MapImageUrl  string  `json:"mapImageUrl,omitempty"`
	TeamScores   *[2]int `json:"teamScores,omitempty"`
	Outcome      string  `json:"outcome,omitempty"`
	ScoreMine    *int    `json:"scoreMine,omitempty"`
	ScoreTheirs  *int    `json:"scoreTheirs,omitempty"`
	// ReadyStandard / ReadyHigh: the match's map mesh and (when it has a map variant) its
	// variant layer are on disk in the current build format at that quality, so opening it at
	// that quality loads without a build. Maps build only when a match is opened, so the list
	// marks which ones are ready, per quality (each quality is its own build).
	ReadyStandard bool                     `json:"readyStandard"`
	ReadyHigh     bool                     `json:"readyHigh"`
	MapBuild      map[string]mapBuildState `json:"mapBuild"`
}

type mapBuildState struct {
	State    string  `json:"state"`
	Position int     `json:"position,omitempty"`
	Progress float64 `json:"progress,omitempty"`
	Stage    string  `json:"stage,omitempty"`
	Error    string  `json:"error,omitempty"`
}

// mapBuildStates caches each job snapshot for this list request, including shared meshes.
func (h serverHandlers) mapBuildStates(rows []listSummary) {
	cache := map[string]meshjobs.Snapshot{}
	snapshot := func(key string) meshjobs.Snapshot {
		if s, ok := cache[key]; ok {
			return s
		}
		s := meshjobs.Snapshot{State: meshjobs.StateAbsent}
		if h.jobs != nil {
			s = h.jobs.Snapshot(key)
		} else if jobModuleReady(h.root, key) {
			s.State = meshjobs.StateReady
		}
		cache[key] = s
		return s
	}
	for i := range rows {
		row := &rows[i]
		row.MapBuild = make(map[string]mapBuildState, 2)
		for _, q := range []meshjobs.Quality{meshjobs.QualityStandard, meshjobs.QualityHigh} {
			state := mapBuildState{State: "missing-or-stale"}
			if key := meshKeyOf(row.Match); key != "" {
				parts := []meshjobs.Snapshot{snapshot(meshjobs.JobKey(key, q))}
				state.State = "ready"
				// The match's own variant layer counts only while it is queued, building or failed:
				// not built yet, it does not hold the row back, since opening the match builds it
				// first (seconds) and the shared map is what takes the time. The runner knows those
				// three without a look at the match's folder, so a list of thousands of matches does
				// not visit every one of theirs on each request.
				if h.jobs != nil {
					if s, ok := h.jobs.Underway(variantJobKey(row.MatchID, q)); ok {
						parts = append(parts, s)
					}
				}
				for i, part := range parts {
					switch part.State {
					case meshjobs.StateBuilding:
						state = mapBuildState{State: "building", Progress: part.Progress, Stage: part.Stage}
					case meshjobs.StateQueued:
						if state.State != "building" && (state.State != "queued" || part.QueuePosition < state.Position) {
							state = mapBuildState{State: "queued", Position: part.QueuePosition}
						}
					case meshjobs.StateFailed:
						if state.State != "building" && state.State != "queued" {
							state = mapBuildState{State: "failed", Error: part.Error}
						}
					case meshjobs.StateReady:
					default:
						if i == 0 && state.State == "ready" {
							state.State = "missing-or-stale"
						}
					}
				}
			}
			row.MapBuild[string(q)] = state
		}
		row.ReadyStandard = row.MapBuild["standard"].State == "ready"
		row.ReadyHigh = row.MapBuild["high"].State == "ready"
	}
}

// markMapsReady sets ReadyStandard and ReadyHigh on each row through ready (the build runner's
// own readiness check). Each distinct map mesh is checked once per quality.
func markMapsReady(rows []listSummary, ready func(string) bool, hasVariant func(id string) bool) {
	meshes := map[string]bool{}
	readyAt := func(row listSummary, quality meshjobs.Quality) bool {
		key := meshKeyOf(row.Match)
		if key == "" {
			return false
		}
		meshKey := meshjobs.JobKey(key, quality)
		ok, seen := meshes[meshKey]
		if !seen {
			ok = ready(meshKey)
			meshes[meshKey] = ok
		}
		if ok && hasVariant(row.MatchID) {
			ok = ready(meshjobs.JobKey(variantPrefix+row.MatchID, quality))
		}
		return ok
	}
	for i := range rows {
		rows[i].ReadyStandard = readyAt(rows[i], meshjobs.QualityStandard)
		rows[i].ReadyHigh = readyAt(rows[i], meshjobs.QualityHigh)
	}
}

// matchlistEntry is one match's derived list fields plus the score and outcome the context
// route's own code produced for the signed-in account (when that player is in the match).
type matchlistEntry struct {
	ModeName        string
	ModeCategory    string
	PlaylistName    string
	IsRanked        bool
	StartTime       string
	MapImageUrl     string
	TeamScores      [2]int
	GameVariant     string
	RoundsAvailable bool
	Players         []build.StatsPlayer
	AccountInMatch  bool
	Result          *matchlistResult // the payload's outcomes and rounds, for another account (nil: an older cache's entry)
	accountName     string
	accountWant     string      // the signed-in xuid the entry was made for ("" when unknown)
	accountXUID     string      // the xuid the account resolved to in this match
	declaredMode    string      // the declared mode (build.StoredDeclaration): the rounds rule
	AccountRow      contextJSON // the score and outcome row for that xuid
}

// matchlistResult is all that an account's score and outcome (contextScore, contextOutcome) read
// of the raw API payload. It is kept with the entry, so another account signing in reads no file
// again: with thousands of matches on a hard drive that was the whole first list once more.
type matchlistResult struct {
	Outcomes     map[string]int `json:"outcomes,omitempty"`     // the outcome code by the payload's PlayerId
	Rounds       map[int][3]int `json:"rounds,omitempty"`       // won, lost and tied by TeamId
	TeamOutcomes map[int]int    `json:"teamOutcomes,omitempty"` // the team's outcome code by TeamId (Teams[].Outcome)
}

// matchlistResultOf takes the result out of a raw payload.
func matchlistResultOf(payload map[string]any) *matchlistResult {
	r := &matchlistResult{Outcomes: map[string]int{}, Rounds: map[int][3]int{}, TeamOutcomes: map[int]int{}}
	for _, v := range array(payload["Players"]) {
		p := object(v)
		if code, ok := p["Outcome"].(float64); ok {
			r.Outcomes[textValue(p["PlayerId"])] = int(code)
		}
	}
	for _, v := range array(payload["Teams"]) {
		team := object(v)
		id, ok := team["TeamId"].(float64)
		if !ok {
			continue
		}
		if code, ok := team["Outcome"].(float64); ok {
			r.TeamOutcomes[int(id)] = int(code)
		}
		core := object(object(team["Stats"])["CoreStats"])
		if core == nil {
			continue
		}
		won, _ := core["RoundsWon"].(float64)
		lost, _ := core["RoundsLost"].(float64)
		tied, _ := core["RoundsTied"].(float64)
		r.Rounds[int(id)] = [3]int{int(won), int(lost), int(tied)}
	}
	return r
}

// payload gives the result back in the payload's own shape, for the context route's code.
func (r *matchlistResult) payload() map[string]any {
	if r == nil {
		return map[string]any{}
	}
	players := make([]any, 0, len(r.Outcomes))
	for id, code := range r.Outcomes {
		players = append(players, map[string]any{"PlayerId": id, "Outcome": float64(code)})
	}
	teams := make([]any, 0, len(r.Rounds))
	for id, n := range r.Rounds {
		teams = append(teams, map[string]any{"TeamId": float64(id), "Stats": map[string]any{"CoreStats": map[string]any{
			"RoundsWon": float64(n[0]), "RoundsLost": float64(n[1]), "RoundsTied": float64(n[2]),
		}}})
	}
	return map[string]any{"Players": players, "Teams": teams}
}

// matchlistCache is the per-match list enrichment, keyed by match id and re-derived only
// when the newest modtime of the match's stored context files changed. One entry per match
// (not per match x account) keeps the map bounded: the per-player values are re-applied
// in place when the signed-in account changes.
//
// With a path (newMatchlistCacheAt) the entries are also kept on disk in the data directory,
// so the first list after a start reads one file instead of every match's stored context (on a
// hard drive with thousands of matches, minutes of seeking). The key is then the match folder's
// time from the match index's listing, which changes whenever a file is written into the folder
// (every store write is a temp file renamed into it), so no folder is listed per request.
type matchlistCache struct {
	mu    sync.Mutex
	files map[string]int64 // the invalidation key the entry was made at
	data  map[string]matchlistEntry
	none  map[string]int64 // matches with no context data, at the key they were looked at
	path  string           // the on-disk copy ("" keeps the cache in memory only)
	read  bool             // the on-disk copy was read
	dirty bool             // an entry changed since the on-disk copy was written

	fillMu  sync.Mutex
	filling store.IndexProgress // the background pass (fill)
	pass    map[string]bool     // the matches it reads
}

func newMatchlistCache() *matchlistCache {
	return &matchlistCache{files: map[string]int64{}, data: map[string]matchlistEntry{}, none: map[string]int64{}}
}

// newMatchlistCacheAt is a cache kept on disk at path as well.
func newMatchlistCacheAt(path string) *matchlistCache {
	c := newMatchlistCache()
	c.path = path
	return c
}

// matchlistDisk is one entry on disk: the derived fields for the account they were made for,
// at the key they were made at.
type matchlistDisk struct {
	Key          int64          `json:"key"`
	Account      string         `json:"account"`
	AccountWant  string         `json:"accountWant,omitempty"`
	AccountXUID  string         `json:"accountXuid,omitempty"`
	DeclaredMode string         `json:"declaredMode,omitempty"`
	Entry        matchlistEntry `json:"entry"`
}

// matchlistCacheVersion is the on-disk format; another version is ignored (re-derived).
// 2: the result keeps each team's outcome (matchlistResult.TeamOutcomes), so a row whose
// player line has no outcome reads the player's team's.
const matchlistCacheVersion = 2

// load reads the on-disk copy once. Caller holds c.mu.
func (c *matchlistCache) load() {
	if c.read || c.path == "" {
		return
	}
	c.read = true
	raw, err := os.ReadFile(c.path)
	if err != nil {
		return
	}
	var doc struct {
		Version int                      `json:"version"`
		Entries map[string]matchlistDisk `json:"entries"`
		None    map[string]int64         `json:"none"`
	}
	if json.Unmarshal(raw, &doc) != nil || doc.Version != matchlistCacheVersion {
		return // unreadable or another format: every entry is derived again
	}
	for id, d := range doc.Entries {
		e := d.Entry
		e.accountName, e.accountWant, e.accountXUID, e.declaredMode = d.Account, d.AccountWant, d.AccountXUID, d.DeclaredMode
		c.data[id], c.files[id] = e, d.Key
	}
	for id, key := range doc.None {
		c.none[id] = key
	}
}

// save writes the entries of the listed matches to disk when one changed (atomically; a failure
// only costs re-deriving at the next start).
func (c *matchlistCache) save(ms []store.Match) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.path == "" || !c.dirty {
		return
	}
	entries := make(map[string]matchlistDisk, len(ms))
	none := map[string]int64{}
	for _, m := range ms {
		if e, ok := c.data[m.MatchID]; ok {
			entries[m.MatchID] = matchlistDisk{Key: c.files[m.MatchID], Account: e.accountName, AccountWant: e.accountWant, AccountXUID: e.accountXUID, DeclaredMode: e.declaredMode, Entry: e}
		} else if key, ok := c.none[m.MatchID]; ok {
			none[m.MatchID] = key
		}
	}
	raw, err := json.Marshal(map[string]any{"version": matchlistCacheVersion, "entries": entries, "none": none})
	if err != nil {
		return
	}
	if err := store.WriteFileAtomic(c.path, raw); err != nil {
		slog.Warn("match list cache not written", "err", err)
		return
	}
	c.dirty = false
}

const (
	// matchlistInlineDerive is the most matches a list request reads the files of itself; more
	// are read in the background (fill) while the list shows without their details.
	matchlistInlineDerive = 64
	// matchlistWorkers is how many matches a background pass reads at once: each is a handful of
	// small files, which a drive answers faster when several are asked for.
	matchlistWorkers = 4
	// matchlistSaveEvery is how often a background pass writes what it has read, so one that is
	// stopped halfway keeps most of it.
	matchlistSaveEvery = 20 * time.Second
)

// fill starts reading the list fields of ms in the background when more than
// matchlistInlineDerive matches need it: a match store copied in or moved, thousands of matches
// on a hard drive, is many minutes. It answers the matches the running pass reads, nil when none
// runs (the request then reads the few it needs itself). One pass runs at a time, in the order
// of ms, so the top of the list gets its details first.
func (c *matchlistCache) fill(root *store.Root, ms []store.Match, account matchlistAccount, mods map[string]int64) map[string]bool {
	c.fillMu.Lock()
	defer c.fillMu.Unlock()
	if c.filling.Running {
		return c.pass
	}
	var ids []string
	for _, m := range ms {
		key := mods[m.MatchID]
		if key == 0 {
			continue // not in the index: the request reads its folder for a key
		}
		if _, known := c.cached(m.MatchID, account, key); !known {
			ids = append(ids, m.MatchID)
		}
	}
	if len(ids) <= matchlistInlineDerive {
		return nil
	}
	c.pass = make(map[string]bool, len(ids))
	for _, id := range ids {
		c.pass[id] = true
	}
	c.filling = store.IndexProgress{Running: true, Total: len(ids)}
	go func() {
		c.deriveAll(root, ms, ids, account, mods)
		c.fillMu.Lock()
		c.filling.Running, c.pass = false, nil
		c.fillMu.Unlock()
	}()
	return c.pass
}

// details is how far the background pass is; Running is false when none runs.
func (c *matchlistCache) details() store.IndexProgress {
	c.fillMu.Lock()
	defer c.fillMu.Unlock()
	return c.filling
}

// deriveAll derives the entries of ids, matchlistWorkers at a time, counting each, and writes the
// cache as it goes and at the end.
func (c *matchlistCache) deriveAll(root *store.Root, ms []store.Match, ids []string, account matchlistAccount, mods map[string]int64) {
	next := make(chan string)
	var wg sync.WaitGroup
	for range matchlistWorkers {
		wg.Go(func() {
			for id := range next {
				c.deriveOne(root, id, account, mods[id])
				c.fillMu.Lock()
				c.filling.Done++
				c.fillMu.Unlock()
			}
		})
	}
	started, saved := time.Now(), time.Now()
	for _, id := range ids {
		next <- id
		if time.Since(saved) >= matchlistSaveEvery {
			c.save(ms)
			saved = time.Now()
		}
	}
	close(next)
	wg.Wait()
	c.save(ms)
	slog.Info("match list details read", "matches", len(ids), "seconds", int(time.Since(started).Seconds()))
}

// deriveOne derives one match for a background pass. A match whose stored data breaks the
// reading costs its own row's details, never the server.
func (c *matchlistCache) deriveOne(root *store.Root, id string, account matchlistAccount, key int64) {
	defer func() {
		if e := recover(); e != nil {
			slog.Error("match list details not read", "match_id", id, "err", e)
			c.keep(id, nil, key)
		}
	}()
	c.entry(root, id, account, key)
}

// matchlistEnriched answers the match list with the stored summaries plus the list fields.
// A match whose context data is absent or unreadable keeps today's fields and omits the
// new ones; it never fails the list. So does one whose files a background pass has yet to
// read (fill). account is the signed-in account (empty when none is known): when that player
// is in a match, the row carries that player's outcome and score.
func matchlistEnriched(root *store.Root, ms []store.Match, account matchlistAccount, cache *matchlistCache) []listSummary {
	out := make([]listSummary, 0, len(ms))
	mods := root.IndexMods()
	pass, read := cache.fill(root, ms, account, mods), 0
	if pass == nil {
		defer cache.save(ms) // a running pass writes the cache itself
	}
	for _, m := range ms {
		s := listSummary{Match: m}
		if m.MatchID != "" {
			e, known := cache.cached(m.MatchID, account, mods[m.MatchID])
			// While a pass runs, its own matches wait for it; one stored since is read here.
			if !known && (pass == nil || !pass[m.MatchID] && read < matchlistInlineDerive) {
				e = cache.entry(root, m.MatchID, account, mods[m.MatchID])
				read++
			}
			if e != nil {
				s.ModeName, s.ModeCategory = e.ModeName, e.ModeCategory
				s.PlaylistName, s.IsRanked = e.PlaylistName, e.IsRanked
				s.StartTime, s.MapImageUrl = e.StartTime, e.MapImageUrl
				s.TeamScores = matchlistTeamScores(e)
				if e.AccountInMatch {
					row := e.AccountRow
					s.Outcome = textValue(row["outcome"])
					if mine, ok := contextNumber(row["score_mine"]); ok {
						v := int(mine)
						s.ScoreMine = &v
					}
					if theirs, ok := contextNumber(row["score_theirs"]); ok {
						v := int(theirs)
						s.ScoreTheirs = &v
					}
				}
			}
		}
		out = append(out, s)
	}
	return out
}

// entry returns the derived fields for id (nil when the match has no context data),
// re-deriving the entry when the stored files changed and re-applying the per-player
// values when the signed-in account changed.
func (c *matchlistCache) entry(root *store.Root, id string, account matchlistAccount, folderMod int64) *matchlistEntry {
	// The invalidation key is the match folder's time from the match index's listing
	// (folderMod), which changes with every file written into the folder; without one (0) it
	// is the newest modtime of the folder's files, read here. A key that moves re-derives the
	// entry: a stale key is a re-derivation, never a wrong answer.
	dir := matchlistDir(root, id)
	key := folderMod
	if key == 0 {
		key = matchlistNewestModtime(dir)
	}
	if e, known := c.cached(id, account, key); known {
		return e
	}
	e, err := matchlistDerive(root, id, dir, account)
	if err == nil || errors.Is(err, errNoContextData) {
		c.keep(id, e, key)
	}
	return e
}

// cached is the derived fields of id made at key, for account (nil when the match was looked at
// and has no context data). known is false when the match's files have to be read for them.
func (c *matchlistCache) cached(id string, account matchlistAccount, key int64) (entry *matchlistEntry, known bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.load()
	if key == 0 {
		return nil, false
	}
	if c.none[id] == key {
		return nil, true
	}
	e, ok := c.data[id]
	if !ok || c.files[id] != key {
		return nil, false
	}
	if e.accountName != account.Name || e.accountWant != account.XUID {
		if e.Result == nil {
			return nil, false // from a cache written before the result was kept
		}
		matchlistAccountOutcomes(&e, account)
		c.data[id] = e
		c.dirty = true
	}
	return &e, true
}

// keep records what the files of id gave at key: the derived fields, or nil for a match with no
// context data.
func (c *matchlistCache) keep(id string, e *matchlistEntry, key int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.dirty = true
	if e == nil {
		delete(c.data, id)
		delete(c.files, id)
		c.none[id] = key
		return
	}
	delete(c.none, id)
	c.data[id], c.files[id] = *e, key
}

// matchlistDir is the stored context data of one match (the match folder, the same folder
// the context route reads its variant files from).
func matchlistDir(root *store.Root, id string) string {
	meta, err := root.MatchMetaPath(id)
	if err != nil {
		return ""
	}
	return filepath.Dir(meta)
}

// matchlistNewestModtime is the newest modtime of the files in dir (0 when the folder is
// absent): the invalidation key of the cache.
func matchlistNewestModtime(dir string) int64 {
	if dir == "" {
		return 0
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	newest := int64(0)
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		if m := info.ModTime().UnixNano(); m > newest {
			newest = m
		}
	}
	return newest
}

// errNoContextData says a match has no context data to list: its stored files were looked at.
var errNoContextData = errors.New("no context data stored")

// matchlistDerive reads the match's stored context files and derives the list fields with
// the context route's own code (matchFacts, contextHeader, contextCachedFieldsFor and the
// per-player score and outcome). A match without a readable stats-full.json (the full API
// payload the context header reads from) has no list fields at all: errNoContextData. Any other
// error is the drive's (gone, busy), which says nothing about the match: it is asked again.
func matchlistDerive(root *store.Root, id, dir string, account matchlistAccount) (*matchlistEntry, error) {
	if dir == "" {
		return nil, errNoContextData
	}
	raw, err := os.ReadFile(filepath.Join(dir, "stats-full.json"))
	if errors.Is(err, fs.ErrNotExist) {
		if _, gone := os.Stat(dir); gone == nil {
			return nil, errNoContextData
		}
	}
	if err != nil {
		return nil, err
	}
	var payload map[string]any
	if json.Unmarshal(raw, &payload) != nil {
		return nil, errNoContextData
	}
	facts, _, _, _, err := matchFacts(raw)
	if err != nil {
		return nil, errNoContextData
	}
	meta, err := root.MatchMeta(id)
	if err != nil {
		meta = store.Match{MatchID: id}
	}
	if facts.GameVariantName == "" {
		var stats build.Stats
		if sraw, err := os.ReadFile(filepath.Join(dir, "stats.json")); err == nil {
			_ = json.Unmarshal(sraw, &stats)
		}
		facts.GameVariantName = stats.GameVariantName
		if facts.TeamScores == nil {
			facts.TeamScores = stats.TeamScores
		}
	}
	facts.DeclaredMode = build.StoredDeclaration(filepath.Join(dir, "stats.json"), filepath.Join(dir, "chunks")).Mode.Mode
	var e matchlistEntry
	e.Players = facts.Players
	e.GameVariant = facts.GameVariantName
	e.declaredMode = facts.DeclaredMode
	e.TeamScores, e.RoundsAvailable = matchlistReading(
		facts.DeclaredMode, facts.TeamScores, facts.TeamRoundsWon)
	header := contextHeader(meta, facts, payload, "")
	e.ModeName, e.ModeCategory = textValue(header["mode_ui"]), textValue(header["mode_category"])
	if name := textValue(object(object(payload["MatchInfo"])["Playlist"])["PublicName"]); name != "" {
		e.PlaylistName = contextPlaylistLabel(name)
	}
	e.IsRanked, _ = header["is_ranked"].(bool)
	e.StartTime = textValue(header["start_time"])
	cached := contextCachedFieldsFor(root, id, textValue(header["map_id"]))
	if cached.Mode != "" {
		e.ModeName, e.ModeCategory = cached.Mode, cached.Category
	}
	if cached.PlaylistLabel != "" {
		e.PlaylistName = cached.PlaylistLabel
	}
	e.MapImageUrl = cached.MapImageURL
	e.Result = matchlistResultOf(payload)
	matchlistAccountOutcomes(&e, account)
	return &e, nil
}

// matchlistReading is the per-team reading of the header's score source: the fresh rounds
// for a rounds-deciding variant (both teams read), else the final team score. ok is false
// when neither reading is available (the score is then not claimed at all).
func matchlistReading(mode string, teamScores *[2]int, roundsWon *[2][3]int) ([2]int, bool) {
	if contextRoundsDecide(mode) && roundsWon != nil {
		r := *roundsWon
		if r[0] != [3]int{} && r[1] != [3]int{} {
			return [2]int{r[0][0], r[1][0]}, true
		}
	}
	if teamScores != nil {
		return *teamScores, true
	}
	return [2]int{}, false
}

// scorePairReal says whether a team score pair is one a row may show: both zero or more. The
// service can give a team a negative score (seen as -1 on a ranked game with no result), which
// is never a real score; the row then shows none, as contextScore already does.
func scorePairReal(p [2]int) bool {
	return p[0] >= 0 && p[1] >= 0
}

// matchlistTeamScores is the team score pair a stored row sends: the entry's, or nil when
// either team's is negative.
func matchlistTeamScores(e *matchlistEntry) *[2]int {
	if !scorePairReal(e.TeamScores) {
		return nil
	}
	pair := e.TeamScores
	return &pair
}

// matchlistAccount is the signed-in account the list is made for: its gamertag and, when the
// credentials carry it, its xuid (both "" when no one is signed in).
type matchlistAccount struct {
	Name string
	XUID string
}

// matchlistAccountOutcomes runs the context route's own score and outcome code for the one
// account the list may name (none when no one is signed in) and stores the player's values
// on the entry: e.accountXUID, e.AccountInMatch and e.AccountRow. The account is matched to
// the roster by xuid when the credentials carry one (the stored payload's PlayerId is always
// there, its Gamertag usually is not), else by name, case and spacing insensitive (the same
// match the web does). The score is fed to contextScore as the entry's per-team reading
// (fresh rounds for a rounds-deciding variant, else final points), so the row shows what
// the header's score source gives it, from that player's point of view; the outcome is the raw
// payload's (kept as e.Result), narrowed to the xuid the account resolved to.
func matchlistAccountOutcomes(e *matchlistEntry, account matchlistAccount) {
	e.AccountInMatch = false
	e.AccountRow = contextJSON{}
	e.accountName = account.Name
	e.accountWant = account.XUID
	e.accountXUID = ""
	xuid := matchlistAccountXUID(e.Players, account)
	if xuid == "" {
		return
	}
	e.AccountInMatch = true
	e.accountXUID = xuid
	stats := build.Stats{Players: e.Players}
	pair := e.TeamScores
	stats.TeamScores = &pair
	if e.RoundsAvailable {
		rounds := [2][3]int{{e.TeamScores[0], 0, 0}, {e.TeamScores[1], 0, 0}}
		stats.TeamRoundsWon = &rounds
		stats.GameVariantName = e.GameVariant
		stats.DeclaredMode = e.declaredMode
	}
	row, payload := contextJSON{}, e.Result.payload()
	contextScore(row, stats, payload, xuid)
	contextOutcome(row, payload, xuid)
	if _, named := row["outcome"]; !named {
		if code, ok := matchlistTeamOutcome(e, xuid); ok {
			contextOutcome(row, map[string]any{"Players": []any{map[string]any{"PlayerId": "xuid(" + xuid + ")", "Outcome": float64(code)}}}, xuid)
		}
	}
	e.AccountRow = row
}

// matchlistTeamOutcome is the outcome code of the team the player (xuid) ended the match on,
// from the payload's Teams[].Outcome (the same value the not-stored rows read, remoteScoreOf).
// It stands in only when the player's own line names no outcome (absent or 0). ok is false
// when the result carries no team outcome for that team.
func matchlistTeamOutcome(e *matchlistEntry, xuid string) (int, bool) {
	if e.Result == nil {
		return 0, false
	}
	for _, p := range e.Players {
		if matchlistBareXUID(p.XUID) != xuid {
			continue
		}
		code, ok := e.Result.TeamOutcomes[p.TeamID]
		return code, ok && code != 0
	}
	return 0, false
}

// matchlistAccountXUID resolves the signed-in account's xuid in a match: the roster player
// with the account's xuid when it is known, else the roster player whose stored name
// matches the gamertag, case and spacing insensitive (the same match the web does). ""
// when the account is not in the match or has no xuid there.
//
// An id beats a name: with the account's xuid known, a roster player whose own xuid is
// different never matches by name (another person can carry the same gamertag text). The
// name match applies only when the account's xuid is unknown.
func matchlistAccountXUID(players []build.StatsPlayer, account matchlistAccount) string {
	want := matchlistBareXUID(account.XUID)
	if want != "" {
		for _, p := range players {
			if matchlistBareXUID(p.XUID) == want {
				return p.XUID
			}
		}
	}
	wanted := matchlistFoldName(account.Name)
	if wanted == "" {
		return ""
	}
	for _, p := range players {
		if want != "" && p.XUID != "" {
			continue // its own xuid is not the account's (checked above): a name alone never matches it
		}
		if p.XUID != "" && matchlistFoldName(p.Name) == wanted {
			return p.XUID
		}
	}
	return ""
}

// matchlistBareXUID is an xuid without the payload's "xuid(...)" wrapper.
func matchlistBareXUID(xuid string) string {
	return strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(xuid), "xuid("), ")")
}

// matchlistFoldName is the roster match key: case-folded with whitespace removed, so a
// stored name and the credential's gamertag match despite display differences.
func matchlistFoldName(name string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(name) {
		if !unicode.IsSpace(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}
