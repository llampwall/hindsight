// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_matchlist.go — the list-side half of the match context: the fields a match-select
// row needs (mode, playlist, outcome, score, start time, map image), derived from the same
// stored data the context route reads, without re-reading the film and without failing the
// list when a match's context data is missing.

import (
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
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
				if hasMatchMvar(h.root, row.MatchID) {
					parts = append(parts, snapshot(variantJobKey(row.MatchID, q)))
				}
				state.State = "ready"
				// The match's own variant layer counts only while it is queued, building or failed:
				// not built yet, it does not hold the row back, since opening the match builds it
				// first (seconds) and the shared map is what takes the time.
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
	accountName     string
	payload         map[string]any // the raw API payload, kept for per-account re-runs
	accountWant     string         // the signed-in xuid the entry was made for ("" when unknown)
	accountXUID     string         // the xuid the account resolved to in this match
	declaredMode    string         // the declared mode (build.StoredDeclaration): the rounds rule
	AccountRow      contextJSON    // the score and outcome row for that xuid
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
	path  string // the on-disk copy ("" keeps the cache in memory only)
	read  bool   // the on-disk copy was read
	dirty bool   // an entry changed since the on-disk copy was written
}

func newMatchlistCache() *matchlistCache {
	return &matchlistCache{files: map[string]int64{}, data: map[string]matchlistEntry{}}
}

// newMatchlistCacheAt is a cache kept on disk at path as well.
func newMatchlistCacheAt(path string) *matchlistCache {
	c := newMatchlistCache()
	c.path = path
	return c
}

// matchlistDisk is one entry on disk: the derived fields for the account they were made for,
// at the key they were made at. The raw payload is not kept: an entry read back is re-derived
// when the signed-in account changes.
type matchlistDisk struct {
	Key          int64          `json:"key"`
	Account      string         `json:"account"`
	AccountWant  string         `json:"accountWant,omitempty"`
	AccountXUID  string         `json:"accountXuid,omitempty"`
	DeclaredMode string         `json:"declaredMode,omitempty"`
	Entry        matchlistEntry `json:"entry"`
}

// matchlistCacheVersion is the on-disk format; another version is ignored (re-derived).
const matchlistCacheVersion = 1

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
	}
	if json.Unmarshal(raw, &doc) != nil || doc.Version != matchlistCacheVersion {
		return // unreadable or another format: every entry is derived again
	}
	for id, d := range doc.Entries {
		e := d.Entry
		e.accountName, e.accountWant, e.accountXUID, e.declaredMode = d.Account, d.AccountWant, d.AccountXUID, d.DeclaredMode
		c.data[id], c.files[id] = e, d.Key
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
	for _, m := range ms {
		if e, ok := c.data[m.MatchID]; ok {
			entries[m.MatchID] = matchlistDisk{Key: c.files[m.MatchID], Account: e.accountName, AccountWant: e.accountWant, AccountXUID: e.accountXUID, DeclaredMode: e.declaredMode, Entry: e}
		}
	}
	raw, err := json.Marshal(map[string]any{"version": matchlistCacheVersion, "entries": entries})
	if err != nil {
		return
	}
	if err := store.WriteFileAtomic(c.path, raw); err != nil {
		slog.Warn("match list cache not written", "err", err)
		return
	}
	c.dirty = false
}

// matchlistEnriched answers the match list with the stored summaries plus the list fields.
// A match whose context data is absent or unreadable keeps today's fields and omits the
// new ones; it never fails the list. account is the signed-in account (empty when none
// is known): when that player is in a match, the row carries that player's outcome and
// score.
func matchlistEnriched(root *store.Root, ms []store.Match, account matchlistAccount, cache *matchlistCache) []listSummary {
	out := make([]listSummary, 0, len(ms))
	mods := root.IndexMods()
	defer cache.save(ms)
	for _, m := range ms {
		s := listSummary{Match: m}
		if m.MatchID != "" {
			if e := cache.entry(root, m.MatchID, account, mods[m.MatchID]); e != nil {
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
	newest := folderMod
	if newest == 0 {
		newest = matchlistNewestModtime(dir)
	}
	c.mu.Lock()
	c.load()
	e, ok := c.data[id]
	stale := !ok || newest == 0 || newest != c.files[id]
	if !stale && (e.accountName != account.Name || e.accountWant != account.XUID) {
		if e.payload == nil {
			stale = true // read back from disk without its payload: derive it again
		} else {
			matchlistAccountOutcomes(&e, account)
			c.data[id] = e
			c.dirty = true
		}
	}
	c.mu.Unlock()
	if stale {
		d := matchlistDerive(root, id, dir, account)
		if d == nil {
			return nil // no context data: the row keeps only its stored fields
		}
		// The raw payload is not kept: for thousands of matches it is hundreds of megabytes.
		// An account change re-derives instead (the payload is read again then).
		d.payload = nil
		c.mu.Lock()
		c.files[id] = newest
		c.data[id] = *d
		c.dirty = true
		c.mu.Unlock()
		e = *d
	}
	return &e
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

// matchlistDerive reads the match's stored context files and derives the list fields with
// the context route's own code (matchFacts, contextHeader, contextCachedFieldsFor and the
// per-player score and outcome). A match without stats-full.json (the full API payload
// the context header reads from) has no list fields at all and returns nil.
func matchlistDerive(root *store.Root, id, dir string, account matchlistAccount) *matchlistEntry {
	if dir == "" {
		return nil
	}
	raw, err := os.ReadFile(filepath.Join(dir, "stats-full.json"))
	if err != nil {
		return nil // no full payload: no context data to list
	}
	var payload map[string]any
	if json.Unmarshal(raw, &payload) != nil {
		return nil
	}
	facts, _, _, _, err := matchFacts(raw)
	if err != nil {
		return nil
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
	e.payload = payload
	matchlistAccountOutcomes(&e, account)
	return &e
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
// the header's score source gives it, from that player's point of view; the outcome is read
// from the stored raw payload, narrowed to the xuid the account resolved to.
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
	row := contextJSON{}
	contextScore(row, stats, e.payload, xuid)
	contextOutcome(row, e.payload, xuid)
	e.AccountRow = row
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
