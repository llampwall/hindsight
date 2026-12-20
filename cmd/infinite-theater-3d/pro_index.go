// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// pro_index.go — `pro-index`: index the pro film archive (fetch_player.go) as CSV tables for
// per-player analyses. It reads <out>\matches\<id>\stats-full.json (the stats service's raw
// match stats), the per-player fetch logs <out>\players\*.jsonl (map and mode names) and
// <out>\pro-players.txt (the tracked gamertags), and writes into <out>\index:
//
//   - matches.csv: one row per match (times, map and mode ids and names, playlist, team scores,
//     film chunk count);
//   - player_matches.csv: one row per player per match: the gamertag the match's film gives him
//     (pro_index_names.go), the CoreStats scalars, the medal count, the participation scalars and
//     the mode block's scalars as mode_<field> columns;
//   - players.csv: every xuid seen with his gamertag: the listed name for the tracked pros, else
//     the name in his newest named match;
//   - build-db.sql: a sqlite3 CLI script that loads the three CSVs (column types inferred from
//     the values), then pros.db when sqlite3 is on PATH.
//
// Columns are snake_case of the service's field names; ISO-8601 durations (PT22.7S) become
// seconds. Everything is rebuilt from scratch each run, and a match folder whose
// stats-full.json is missing or unreadable (a download still writing it) is skipped. Progress
// goes to <out>\index\pro-index.log (a GUI-subsystem build has no stdout of its own).

package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// proIndexTable is one CSV table: its columns in order and its rows keyed by column.
type proIndexTable struct {
	name string
	cols []string
	seen map[string]bool
	rows []map[string]string
}

func newProIndexTable(name string, cols ...string) *proIndexTable {
	t := &proIndexTable{name: name, seen: map[string]bool{}}
	for _, c := range cols {
		t.addCol(c)
	}
	return t
}

func (t *proIndexTable) addCol(c string) {
	if !t.seen[c] {
		t.seen[c] = true
		t.cols = append(t.cols, c)
	}
}

// add appends a row; columns it names that the table lacks are added at the end.
func (t *proIndexTable) add(row map[string]string, order []string) {
	for _, c := range order {
		t.addCol(c)
	}
	t.rows = append(t.rows, row)
}

// statsFull is the part of stats-full.json the index reads; the stats blocks stay raw so
// their scalar fields are read generically.
type statsFull struct {
	MatchID   string `json:"MatchId"`
	MatchInfo struct {
		StartTime        string `json:"StartTime"`
		EndTime          string `json:"EndTime"`
		Duration         string `json:"Duration"`
		PlayableDuration string `json:"PlayableDuration"`
		MapVariant       struct {
			AssetID   string `json:"AssetId"`
			VersionID string `json:"VersionId"`
		} `json:"MapVariant"`
		UgcGameVariant struct {
			AssetID   string `json:"AssetId"`
			VersionID string `json:"VersionId"`
		} `json:"UgcGameVariant"`
		Playlist *struct {
			AssetID   string `json:"AssetId"`
			VersionID string `json:"VersionId"`
		} `json:"Playlist"`
		GameVariantCategory json.RawMessage `json:"GameVariantCategory"`
		TeamsEnabled        bool            `json:"TeamsEnabled"`
	} `json:"MatchInfo"`
	Teams []struct {
		TeamID  int `json:"TeamId"`
		Outcome int `json:"Outcome"`
		Rank    int `json:"Rank"`
		Stats   struct {
			CoreStats struct {
				Score json.Number `json:"Score"`
			} `json:"CoreStats"`
		} `json:"Stats"`
	} `json:"Teams"`
	Players []statsFullPlayer `json:"Players"`
}

type statsFullPlayer struct {
	PlayerID          string                     `json:"PlayerId"`
	PlayerType        int                        `json:"PlayerType"`
	BotAttributes     json.RawMessage            `json:"BotAttributes"`
	LastTeamID        int                        `json:"LastTeamId"`
	Outcome           int                        `json:"Outcome"`
	Rank              int                        `json:"Rank"`
	ParticipationInfo map[string]json.RawMessage `json:"ParticipationInfo"`
	PlayerTeamStats   []struct {
		TeamID int                        `json:"TeamId"`
		Stats  map[string]json.RawMessage `json:"Stats"`
	} `json:"PlayerTeamStats"`
}

// matchNames are a match's display names from the fetch logs.
type matchNames struct{ Map, Mode string }

func runProIndex(args []string) error {
	fs := flag.NewFlagSet("pro-index", flag.ContinueOnError)
	data := fs.String("data", "", dataDirHelp)
	out := fs.String("out", "", `archive folder (required); the index goes to <out>\index`)
	noResolve := fs.Bool("no-resolve", false, "do not sign in to resolve the tracked gamertags' xuids (use the cache only)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *out == "" {
		return errors.New("pro-index needs --out <archive folder>")
	}
	indexDir := filepath.Join(*out, "index")
	if err := os.MkdirAll(indexDir, 0o755); err != nil {
		return err
	}
	logFile, err := os.OpenFile(filepath.Join(indexDir, "pro-index.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer logFile.Close()
	logw := io.Writer(logFile)
	if !strings.EqualFold(filepath.Base(os.Stdout.Name()), serverLogName) {
		logw = io.MultiWriter(os.Stdout, logFile)
	}
	say := func(format string, a ...any) {
		fmt.Fprintf(logw, "%s %s\n", time.Now().Format("2006-01-02 15:04:05"), fmt.Sprintf(format, a...))
	}
	say("pro-index: indexing %s", *out)

	names := readFetchLogNames(filepath.Join(*out, "players"), say)
	tracked := readProPlayers(filepath.Join(*out, "pro-players.txt"))
	xuids := resolveProXUIDs(*data, filepath.Join(indexDir, "pro-xuids.json"), tracked, *noResolve, say)

	matches := newProIndexTable("matches", "match_id", "start_time", "end_time", "duration_seconds",
		"playable_duration_seconds", "map_asset_id", "map_version_id", "map_name", "mode_asset_id",
		"mode_version_id", "mode_name", "game_variant_category", "playlist_id", "is_custom",
		"teams_enabled", "team0_score", "team1_score", "team_scores", "player_count", "bot_count", "film_chunks")
	players := newProIndexTable("player_matches", "match_id", "xuid", "gamertag", "is_bot", "team_id", "outcome", "rank", "medal_count")
	counts := map[string]int{}
	bots := map[string]bool{}
	seen := map[string][]nameSeen{}

	entries, err := os.ReadDir(filepath.Join(*out, "matches"))
	if err != nil {
		return err
	}
	var dirs []string
	for _, e := range entries {
		if e.IsDir() {
			dirs = append(dirs, e.Name())
		}
	}
	tags := matchGamertags(filepath.Join(*out, "matches"), filepath.Join(indexDir, "gamertags.json"), dirs, say)
	skipped := 0
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		dir := filepath.Join(*out, "matches", e.Name())
		b, err := os.ReadFile(filepath.Join(dir, "stats-full.json"))
		if err != nil {
			skipped++
			continue
		}
		var sf statsFull
		if err := json.Unmarshal(b, &sf); err != nil || sf.MatchID == "" {
			say("skip %s: stats-full.json unreadable", e.Name())
			skipped++
			continue
		}
		row, prows := proIndexMatchRows(&sf)
		n := names[strings.ToLower(sf.MatchID)]
		row["map_name"], row["mode_name"] = n.Map, n.Mode
		if row["mode_name"] == "" {
			row["mode_name"] = shortStatsVariantName(dir)
		}
		row["film_chunks"] = strconv.Itoa(countFiles(filepath.Join(dir, "chunks")))
		matches.add(row, nil)
		gts := tags[e.Name()]
		for _, pr := range prows {
			if gt := gts[pr.row["xuid"]]; gt != "" {
				pr.row["gamertag"] = gt
				seen[pr.row["xuid"]] = append(seen[pr.row["xuid"]], nameSeen{row["start_time"], gt})
			}
			players.add(pr.row, pr.order)
			counts[pr.row["xuid"]]++
			if pr.row["is_bot"] == "1" {
				bots[pr.row["xuid"]] = true
			}
		}
	}
	say("%d matches indexed, %d folders skipped, %d player rows", len(matches.rows), skipped, len(players.rows))

	playersT := newProIndexTable("players", "xuid", "gamertag", "is_tracked", "is_bot", "match_count")
	byXUID := map[string]string{}
	for gt, x := range xuids {
		byXUID[x] = gt
	}
	all := map[string]bool{}
	for x := range counts {
		all[x] = true
	}
	for x := range byXUID {
		all[x] = true
	}
	ids := make([]string, 0, len(all))
	for x := range all {
		ids = append(ids, x)
	}
	sort.Slice(ids, func(i, j int) bool {
		if counts[ids[i]] != counts[ids[j]] {
			return counts[ids[i]] > counts[ids[j]]
		}
		return ids[i] < ids[j]
	})
	latest := latestGamertags(seen)
	named := 0
	for _, x := range ids {
		gt := byXUID[x]
		tracked := gt != ""
		if !tracked {
			gt = latest[x]
		}
		if gt != "" {
			named++
		}
		playersT.add(map[string]string{"xuid": x, "gamertag": gt, "is_tracked": boolDigit(tracked),
			"is_bot": boolDigit(bots[x]), "match_count": strconv.Itoa(counts[x])}, nil)
	}
	say("%d of %d players named", named, len(ids))
	for gt := range tracked {
		if xuids[gt] == "" {
			say("tracked player %q has no xuid (not resolved)", gt)
		}
	}

	tables := []*proIndexTable{matches, players, playersT}
	for _, t := range tables {
		if err := writeProIndexCSV(filepath.Join(indexDir, t.name+".csv"), t); err != nil {
			return err
		}
	}
	script := proIndexSQL(tables)
	if err := writeFileAtomic(filepath.Join(indexDir, "build-db.sql"), []byte(script)); err != nil {
		return err
	}
	say("wrote matches.csv, player_matches.csv (%d columns), players.csv (%d players), build-db.sql", len(players.cols), len(playersT.rows))
	if err := buildProDB(indexDir); err != nil {
		say("pros.db not built: %v", err)
	} else {
		say("wrote pros.db")
		// The extract's tables (pro_extract.go) are dropped with the old db: load them again.
		if err := runProExtractSQL(indexDir); err != nil {
			say("extract tables not reloaded: %v", err)
		}
	}
	return nil
}

// proPlayerRow is one player's row with its columns in the order the stats gave them.
type proPlayerRow struct {
	row   map[string]string
	order []string
}

// proIndexMatchRows turns one match's stats into its matches.csv row (without names and
// chunk count) and its player_matches.csv rows.
func proIndexMatchRows(sf *statsFull) (map[string]string, []proPlayerRow) {
	mi := &sf.MatchInfo
	row := map[string]string{
		"match_id":                  sf.MatchID,
		"start_time":                mi.StartTime,
		"end_time":                  mi.EndTime,
		"duration_seconds":          isoDurationSeconds(mi.Duration),
		"playable_duration_seconds": isoDurationSeconds(mi.PlayableDuration),
		"map_asset_id":              mi.MapVariant.AssetID,
		"map_version_id":            mi.MapVariant.VersionID,
		"mode_asset_id":             mi.UgcGameVariant.AssetID,
		"mode_version_id":           mi.UgcGameVariant.VersionID,
		"game_variant_category":     strings.Trim(string(mi.GameVariantCategory), `"`),
		"is_custom":                 boolDigit(mi.Playlist == nil),
		"teams_enabled":             boolDigit(mi.TeamsEnabled),
	}
	if mi.Playlist != nil {
		row["playlist_id"] = mi.Playlist.AssetID
	}
	var scores []string
	for _, t := range sf.Teams {
		s := t.Stats.CoreStats.Score.String()
		scores = append(scores, fmt.Sprintf("%d:%s", t.TeamID, s))
		if t.TeamID == 0 || t.TeamID == 1 {
			row[fmt.Sprintf("team%d_score", t.TeamID)] = s
		}
	}
	row["team_scores"] = strings.Join(scores, ";")

	var prows []proPlayerRow
	nBots := 0
	for _, p := range sf.Players {
		isBot := p.PlayerType != 1 || !strings.HasPrefix(p.PlayerID, "xuid(") ||
			(len(p.BotAttributes) > 0 && string(p.BotAttributes) != "null")
		if isBot {
			nBots++
		}
		id := p.PlayerID // a bot's id (bid(...)) is kept whole
		if x, ok := strings.CutPrefix(id, "xuid("); ok {
			id = strings.TrimSuffix(x, ")")
		}
		r := map[string]string{
			"match_id": sf.MatchID,
			"xuid":     id,
			"is_bot":   boolDigit(isBot),
			"team_id":  strconv.Itoa(p.LastTeamID),
			"outcome":  strconv.Itoa(p.Outcome),
			"rank":     strconv.Itoa(p.Rank),
		}
		var order []string
		put := func(col, v string) {
			if _, dup := r[col]; dup {
				return
			}
			r[col] = v
			order = append(order, col)
		}
		for _, kv := range scalarFields(p.ParticipationInfo) {
			put(snakeCase(kv[0]), kv[1])
		}
		// The stats of the team the player ended on (a player moved between teams has one
		// entry per team; the others are left out).
		var stats map[string]json.RawMessage
		for i, ts := range p.PlayerTeamStats {
			if i == 0 || ts.TeamID == p.LastTeamID {
				stats = ts.Stats
			}
			if ts.TeamID == p.LastTeamID {
				break
			}
		}
		if raw, ok := stats["CoreStats"]; ok {
			var core map[string]json.RawMessage
			if json.Unmarshal(raw, &core) == nil {
				for _, kv := range scalarFields(core) {
					put(snakeCase(kv[0]), kv[1])
				}
				r["medal_count"] = strconv.Itoa(medalCount(core["Medals"]))
			}
		}
		// Mode blocks (CaptureTheFlagStats, OddballStats, ZonesStats...): PvpStats repeats
		// CoreStats' kills, deaths and assists, so it is left out.
		blocks := make([]string, 0, len(stats))
		for k := range stats {
			if k != "CoreStats" && k != "PvpStats" {
				blocks = append(blocks, k)
			}
		}
		sort.Strings(blocks)
		for _, k := range blocks {
			var m map[string]json.RawMessage
			if json.Unmarshal(stats[k], &m) != nil {
				continue
			}
			for _, kv := range scalarFields(m) {
				put("mode_"+snakeCase(kv[0]), kv[1])
			}
		}
		prows = append(prows, proPlayerRow{r, order})
	}
	row["player_count"] = strconv.Itoa(len(sf.Players))
	row["bot_count"] = strconv.Itoa(nBots)
	return row, prows
}

// scalarFields lists an object's number, string and bool fields as [name, value] pairs in
// alphabetical key order (objects, arrays and nulls are left out). Bools are 1 or 0 and
// ISO-8601 durations are seconds.
func scalarFields(m map[string]json.RawMessage) [][2]string {
	var out [][2]string
	for _, k := range sortedKeysByRaw(m) {
		raw := bytes.TrimSpace(m[k])
		if len(raw) == 0 {
			continue
		}
		switch raw[0] {
		case '{', '[', 'n':
			continue
		case 't':
			out = append(out, [2]string{k, "1"})
		case 'f':
			out = append(out, [2]string{k, "0"})
		case '"':
			var s string
			if json.Unmarshal(raw, &s) != nil {
				continue
			}
			if d := isoDurationSeconds(s); d != "" {
				s = d
			}
			out = append(out, [2]string{k, s})
		default:
			out = append(out, [2]string{k, string(raw)})
		}
	}
	return out
}

// sortedKeysByRaw orders a decoded object's keys alphabetically (a Go map has no order; the
// table's column order then depends only on which fields exist).
func sortedKeysByRaw(m map[string]json.RawMessage) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func medalCount(raw json.RawMessage) int {
	var medals []struct {
		Count int `json:"Count"`
	}
	if json.Unmarshal(raw, &medals) != nil {
		return 0
	}
	n := 0
	for _, m := range medals {
		n += m.Count
	}
	return n
}

var isoDurationRE = regexp.MustCompile(`^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$`)

// isoDurationSeconds turns an ISO-8601 duration (PT11M11.8381156S) into seconds, or "" when
// the text is not one.
func isoDurationSeconds(s string) string {
	m := isoDurationRE.FindStringSubmatch(s)
	if m == nil || s == "P" || s == "PT" {
		return ""
	}
	total := 0.0
	for i, unit := range []float64{86400, 3600, 60, 1} {
		if m[i+1] != "" {
			v, _ := strconv.ParseFloat(m[i+1], 64)
			total += v * unit
		}
	}
	return strconv.FormatFloat(total, 'f', -1, 64)
}

// snakeCase turns a service field name into a column name: PersonalScore -> personal_score,
// KDA -> kda, EmpAssists -> emp_assists.
func snakeCase(s string) string {
	r := []rune(s)
	var b strings.Builder
	for i, c := range r {
		if unicode.IsUpper(c) {
			if i > 0 && (unicode.IsLower(r[i-1]) || (i+1 < len(r) && unicode.IsLower(r[i+1]) && unicode.IsUpper(r[i-1]))) {
				b.WriteByte('_')
			}
			b.WriteRune(unicode.ToLower(c))
		} else {
			b.WriteRune(c)
		}
	}
	return b.String()
}

func boolDigit(b bool) string {
	if b {
		return "1"
	}
	return "0"
}

func countFiles(dir string) int {
	es, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	n := 0
	for _, e := range es {
		if !e.IsDir() {
			n++
		}
	}
	return n
}

// shortStatsVariantName reads stats.json's gameVariantName, the mode name when no fetch log
// names the match.
func shortStatsVariantName(dir string) string {
	b, err := os.ReadFile(filepath.Join(dir, "stats.json"))
	if err != nil {
		return ""
	}
	var s struct {
		GameVariantName string `json:"gameVariantName"`
	}
	_ = json.Unmarshal(b, &s)
	return s.GameVariantName
}

// readFetchLogNames reads every fetch log's map and mode name per match id (lowercase); the
// last non-empty name wins.
func readFetchLogNames(dir string, say func(string, ...any)) map[string]matchNames {
	names := map[string]matchNames{}
	files, _ := filepath.Glob(filepath.Join(dir, "*.jsonl"))
	for _, f := range files {
		fh, err := os.Open(f)
		if err != nil {
			say("fetch log %s: %v", f, err)
			continue
		}
		sc := bufio.NewScanner(fh)
		sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
		for sc.Scan() {
			var l playerFetchLine
			if json.Unmarshal(sc.Bytes(), &l) != nil || l.Match == "" {
				continue
			}
			id := strings.ToLower(l.Match)
			n := names[id]
			if l.Map != "" {
				n.Map = l.Map
			}
			if l.Mode != "" {
				n.Mode = l.Mode
			}
			names[id] = n
		}
		fh.Close()
	}
	return names
}

var proPlayerLine = regexp.MustCompile(`^\s*\d+\.\s+(.+?)\s*$`)

// readProPlayers reads the numbered gamertags of pro-players.txt ("1. Example Player").
func readProPlayers(path string) map[string]bool {
	out := map[string]bool{}
	b, err := os.ReadFile(path)
	if err != nil {
		return out
	}
	for _, line := range strings.Split(string(b), "\n") {
		if m := proPlayerLine.FindStringSubmatch(strings.TrimRight(line, "\r")); m != nil {
			out[m[1]] = true
		}
	}
	return out
}

// resolveProXUIDs maps each tracked gamertag to its xuid: from the cache file, else from the
// service (signed in from the data dir), and saves the cache. A failed lookup is logged and
// leaves the gamertag out.
func resolveProXUIDs(data, cachePath string, tracked map[string]bool, noResolve bool, say func(string, ...any)) map[string]string {
	cache := map[string]string{}
	if b, err := os.ReadFile(cachePath); err == nil {
		_ = json.Unmarshal(b, &cache)
	}
	out := map[string]string{}
	var missing []string
	for gt := range tracked {
		if x := cache[gt]; x != "" {
			out[gt] = x
		} else {
			missing = append(missing, gt)
		}
	}
	sort.Strings(missing)
	if len(missing) > 0 && !noResolve {
		if err := func() error {
			dir, err := dataDirFor(data)
			if err != nil {
				return err
			}
			ctx := context.Background()
			api, _, err := apiFor(ctx, authClient(dir))
			if err != nil {
				return fmt.Errorf("sign-in: %w", err)
			}
			for _, gt := range missing {
				x, err := api.XUIDForGamertag(ctx, gt)
				if err != nil {
					say("xuid for %q: %v", gt, err)
					continue
				}
				out[gt], cache[gt] = x, x
				say("%s is xuid %s", gt, x)
			}
			return nil
		}(); err != nil {
			say("gamertags not resolved: %v", err)
		}
	}
	if b, err := json.MarshalIndent(cache, "", "  "); err == nil {
		_ = writeFileAtomic(cachePath, b)
	}
	return out
}

func writeProIndexCSV(path string, t *proIndexTable) error {
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	if err := w.Write(t.cols); err != nil {
		return err
	}
	rec := make([]string, len(t.cols))
	for _, row := range t.rows {
		for i, c := range t.cols {
			rec[i] = row[c]
		}
		if err := w.Write(rec); err != nil {
			return err
		}
	}
	w.Flush()
	if err := w.Error(); err != nil {
		return err
	}
	return writeFileAtomic(path, buf.Bytes())
}

// writeFileAtomic writes a temp file beside path and renames it over path.
func writeFileAtomic(path string, b []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// columnType infers a column's SQLite type from its values: INTEGER when every non-empty value
// is an integer, REAL when every one is a number, TEXT otherwise. Ids stay TEXT.
func columnType(t *proIndexTable, col string) string {
	if col == "xuid" || strings.HasSuffix(col, "_id") || col == "match_id" {
		return "TEXT"
	}
	typ := "INTEGER"
	seen := false
	for _, row := range t.rows {
		v := row[col]
		if v == "" {
			continue
		}
		seen = true
		if _, err := strconv.ParseInt(v, 10, 64); err == nil {
			continue
		}
		if _, err := strconv.ParseFloat(v, 64); err == nil {
			typ = "REAL"
			continue
		}
		return "TEXT"
	}
	if !seen {
		return "TEXT"
	}
	return typ
}

// proIndexSQL writes the sqlite3 CLI script that loads the CSVs, run from the index folder:
// sqlite3 pros.db < build-db.sql. Empty cells become NULL.
func proIndexSQL(tables []*proIndexTable) string {
	var b strings.Builder
	b.WriteString("-- Generated by `hindsight pro-index`. Run from this folder: sqlite3 pros.db < build-db.sql\n")
	b.WriteString(".bail on\n.mode csv\n")
	for _, t := range tables {
		fmt.Fprintf(&b, "DROP TABLE IF EXISTS %s;\nCREATE TABLE %s (\n", t.name, t.name)
		for i, c := range t.cols {
			sep := ","
			if i == len(t.cols)-1 {
				sep = ""
			}
			fmt.Fprintf(&b, "  %s %s%s\n", c, columnType(t, c), sep)
		}
		b.WriteString(");\n")
		fmt.Fprintf(&b, ".import --csv --skip 1 %s.csv %s\n", t.name, t.name)
		for _, c := range t.cols {
			if c == "match_id" || c == "xuid" {
				continue
			}
			fmt.Fprintf(&b, "UPDATE %s SET %s = NULL WHERE %s = '';\n", t.name, c, c)
		}
	}
	b.WriteString("CREATE INDEX player_matches_xuid ON player_matches(xuid);\n")
	b.WriteString("CREATE INDEX player_matches_match_id ON player_matches(match_id);\n")
	b.WriteString("CREATE UNIQUE INDEX matches_match_id ON matches(match_id);\n")
	b.WriteString("CREATE UNIQUE INDEX players_xuid ON players(xuid);\n")
	return b.String()
}

// buildProDB runs build-db.sql with the sqlite3 CLI when it is on PATH, into pros.db.tmp, then
// renames it over pros.db.
func buildProDB(indexDir string) error {
	exe, err := exec.LookPath("sqlite3")
	if err != nil {
		return errors.New("sqlite3 is not on PATH")
	}
	script, err := os.ReadFile(filepath.Join(indexDir, "build-db.sql"))
	if err != nil {
		return err
	}
	tmp := filepath.Join(indexDir, "pros.db.tmp")
	if err := os.Remove(tmp); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	cmd := exec.Command(exe, "pros.db.tmp")
	cmd.Dir = indexDir
	cmd.Stdin = bytes.NewReader(script)
	lowerChildPriority(cmd)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("sqlite3: %v: %s", err, strings.TrimSpace(string(out)))
	}
	return os.Rename(tmp, filepath.Join(indexDir, "pros.db"))
}
