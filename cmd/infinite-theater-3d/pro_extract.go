// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// pro_extract.go — `pro-extract`: turn every decoded match of the pro film archive into SQL
// tables, so most analyses are queries on <out>\index\pros.db rather than Go code. For each
// match whose replay document is current (recodeReady), it reads the document the way the
// app's match ledger does (enrichReplayDocument, buildContext, buildLedger: serve_ledger.go)
// and writes four tables into <out>\index:
//
//   - events.csv: every ledger event (kill, death, shot, damage, detonation, pickup, medal...),
//     with its actor and target xuid and team, its place and its weapon key;
//   - shots.csv: every decoded shot with its shooter (the ledger's frame-aware attribution), its
//     instant to the millisecond (t*frameIntervalMs+o), origin, aim heading and pitch, weapon,
//     and the shooter's scope level at the shot (the life's track point `s` at or before the
//     shot's frame, no older than proZoomMaxAgeMs; empty when there is none, e.g. in a vehicle);
//   - lives.csv: one row per life (document track): window, alive time, path length horizontal
//     and 3D, moving time, time inside replication gaps, top horizontal speed (lifeStatsOf);
//   - validation.csv: each player's kills and deaths from events against the stats service's
//     CoreStats (stats-full.json).
//
// Positions are the document's trajectory frame, world units, which the decoder treats as
// meters ("mètres monde (le repère des trajectoires)", film-decoder replay/callouts_catalog.go).
// Speeds are world units per second. Aim heading is degrees in the XY plane (0 = +X, 90 = +Y);
// pitch is degrees up, 0 = flat (a shot with a heading and no pitch is flat).
//
// Each match's rows are cached under <out>\index\extract\<id>\ with a stamp of the replay file
// and proExtractRevision, so a rerun only reads new or re-decoded matches. The tables are then
// loaded into pros.db by extract-db.sql (pro-index runs it again after it rebuilds pros.db).

package main

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// proExtractRevision changes whenever a table's rows would change for the same document, so
// the per-match cache is rebuilt.
const proExtractRevision = 1

// proMovingSpeed is the horizontal speed (world units per second) above which a segment counts
// as moving.
const proMovingSpeed = 0.5

// proZoomMaxAgeMs is the oldest track point a shot's scope level is read from.
const proZoomMaxAgeMs = 1000

var (
	proEventCols = []string{"match_id", "event_id", "kind", "type", "ms", "frame", "actor_xuid", "actor_name", "actor_team",
		"target_xuid", "target_name", "target_team", "x", "y", "z", "pos_from", "weapon"}
	proShotCols = []string{"match_id", "shot_index", "xuid", "name", "team", "slot", "ms", "frame", "x", "y", "z",
		"aim_heading", "aim_pitch", "weapon", "weapon_id", "vehicle_slot", "zoom_level", "zoomed"}
	proLifeCols = []string{"match_id", "life_index", "xuid", "name", "team", "slot", "start_ms", "end_ms", "alive_seconds",
		"path_distance_h", "path_distance_3d", "moving_seconds", "gap_seconds", "gap_count", "max_speed_h", "points"}
	proValidationCols = []string{"match_id", "xuid", "kills_ours", "kills_service", "deaths_ours", "deaths_service"}
)

// proTableNames are the extract's tables in load order.
var proTableNames = []string{"events", "shots", "lives", "validation"}

func proTableCols(name string) []string {
	switch name {
	case "events":
		return proEventCols
	case "shots":
		return proShotCols
	case "lives":
		return proLifeCols
	}
	return proValidationCols
}

func runProExtract(args []string) error {
	fs := flag.NewFlagSet("pro-extract", flag.ContinueOnError)
	data := fs.String("data", "", dataDirHelp)
	out := fs.String("out", "", "archive folder (required)")
	force := fs.Bool("force", false, "re-read every match (ignore the per-match cache)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *out == "" {
		return errors.New("pro-extract needs --out <archive folder>")
	}
	indexDir := filepath.Join(*out, "index")
	say, closeLog, err := proLogger(indexDir, "pro-extract.log")
	if err != nil {
		return err
	}
	defer closeLog()
	root, err := openProStore(*data, *out)
	if err != nil {
		return err
	}
	cat, err := weapons.LoadLabelCatalog()
	if err != nil {
		say("weapon label catalog not loaded (%v): weapon keys come from the document only", err)
	}
	entries, err := os.ReadDir(filepath.Join(*out, "matches"))
	if err != nil {
		return err
	}
	tables := map[string]*proIndexTable{}
	for _, n := range proTableNames {
		tables[n] = newProIndexTable(n, proTableCols(n)...)
	}
	read, cached, failed := 0, 0, 0
	start := time.Now()
	for _, e := range entries {
		id := e.Name()
		if !e.IsDir() || !store.MatchIDValid(id) {
			continue
		}
		if _, err := os.Stat(filepath.Join(*out, "matches", id, "stats-full.json")); err != nil || !recodeReady(root, id) {
			continue
		}
		cacheDir := filepath.Join(indexDir, "extract", id)
		stamp := proExtractStamp(root, id)
		if !*force {
			if rows, ok := readProExtractCache(cacheDir, stamp); ok {
				for n, rs := range rows {
					tables[n].rows = append(tables[n].rows, rs...)
				}
				cached++
				continue
			}
		}
		t0 := time.Now()
		rows, err := proExtractMatch(context.Background(), root, cat, id)
		if err != nil {
			failed++
			say("FAIL %s: %v", id, err)
			continue
		}
		if err := writeProExtractCache(cacheDir, stamp, rows); err != nil {
			say("cache %s not written: %v", id, err)
		}
		for n, rs := range rows {
			tables[n].rows = append(tables[n].rows, rs...)
		}
		read++
		say("read %s in %.1fs: %d events, %d shots, %d lives", id, time.Since(t0).Seconds(), len(rows["events"]), len(rows["shots"]), len(rows["lives"]))
	}
	say("pro-extract: %d matches read, %d from cache, %d failed, %.0fs", read, cached, failed, time.Since(start).Seconds())
	list := make([]*proIndexTable, 0, len(proTableNames))
	for _, n := range proTableNames {
		t := tables[n]
		if err := writeProIndexCSV(filepath.Join(indexDir, n+".csv"), t); err != nil {
			return err
		}
		list = append(list, t)
	}
	say("validation: %s", proValidationSummary(tables["validation"].rows))
	if err := writeFileAtomic(filepath.Join(indexDir, "extract-db.sql"), []byte(proExtractSQL(list))); err != nil {
		return err
	}
	if err := runProExtractSQL(indexDir); err != nil {
		say("tables not loaded into pros.db: %v", err)
	} else {
		say("loaded events, shots, lives and validation into pros.db")
	}
	return nil
}

// proExtractStamp names the inputs of a match's rows: the replay file and the extract revision.
func proExtractStamp(root *store.Root, id string) string {
	s := fmt.Sprintf("rev %d", proExtractRevision)
	if path, err := root.MatchReplayPath(id); err == nil {
		if info, err := os.Stat(path); err == nil {
			s += fmt.Sprintf(" replay %d %d", info.Size(), info.ModTime().UnixNano())
		}
	}
	if info, err := os.Stat(variantPath(root, id, "stats-full.json")); err == nil {
		s += fmt.Sprintf(" stats %d %d", info.Size(), info.ModTime().UnixNano())
	}
	return s
}

func readProExtractCache(dir, stamp string) (map[string][]map[string]string, bool) {
	b, err := os.ReadFile(filepath.Join(dir, "stamp.txt"))
	if err != nil || string(b) != stamp {
		return nil, false
	}
	out := map[string][]map[string]string{}
	for _, n := range proTableNames {
		f, err := os.ReadFile(filepath.Join(dir, n+".csv"))
		if err != nil {
			return nil, false
		}
		recs, err := csv.NewReader(bytes.NewReader(f)).ReadAll()
		if err != nil || len(recs) == 0 {
			return nil, false
		}
		head := recs[0]
		for _, r := range recs[1:] {
			row := make(map[string]string, len(head))
			for i, c := range head {
				if i < len(r) {
					row[c] = r[i]
				}
			}
			out[n] = append(out[n], row)
		}
	}
	return out, true
}

func writeProExtractCache(dir, stamp string, rows map[string][]map[string]string) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	for _, n := range proTableNames {
		t := newProIndexTable(n, proTableCols(n)...)
		t.rows = rows[n]
		if err := writeProIndexCSV(filepath.Join(dir, n+".csv"), t); err != nil {
			return err
		}
	}
	return writeFileAtomic(filepath.Join(dir, "stamp.txt"), []byte(stamp))
}

// proExtractMatch reads one match's document through the ledger and returns its rows by table.
func proExtractMatch(ctx context.Context, root *store.Root, cat weaponsCatalog, id string) (map[string][]map[string]string, error) {
	raw, err := root.LoadReplay(id)
	if err != nil {
		return nil, err
	}
	if enriched, err := enrichReplayDocument(ctx, root, id, cat, raw); err == nil {
		raw = enriched
	}
	doc, err := decodeReplayDocument(raw)
	if err != nil {
		return nil, err
	}
	ctxRes, err := buildContext(root, id, "")
	if err != nil {
		return nil, fmt.Errorf("context: %w", err)
	}
	highlights, _ := ctxRes["highlight_events"].([]contextJSON)
	var t0 int64
	if header, ok := ctxRes["header"].(contextJSON); ok {
		t0 = int64Of(header["t0_ms"])
	}
	led := buildLedger(doc, highlights, t0)
	rows := map[string][]map[string]string{}
	shotEvents := map[string]*ledgerEvent{}
	for i := range led.Events {
		ev := &led.Events[i]
		rows["events"] = append(rows["events"], proEventRow(id, ev))
		if ev.Kind == "shot" {
			shotEvents[ev.ID] = ev
		}
	}
	rows["shots"] = proShotRows(id, doc, shotEvents)
	rows["lives"] = proLifeRows(id, doc)
	service, err := proServiceKD(variantPath(root, id, "stats-full.json"))
	if err != nil {
		return nil, fmt.Errorf("stats-full.json: %w", err)
	}
	rows["validation"] = proValidationRows(id, led.Events, service)
	return rows, nil
}

func proPlayerCols(p *ledgerPlayer) (xuid, name, team string) {
	if p == nil {
		return "", "", ""
	}
	if p.Team != nil {
		team = strconv.Itoa(*p.Team)
	}
	return p.XUID, p.Gamertag, team
}

func proEventRow(id string, ev *ledgerEvent) map[string]string {
	ax, an, at := proPlayerCols(ev.Actor)
	tx, tn, tt := proPlayerCols(ev.Target)
	r := map[string]string{"match_id": id, "event_id": ev.ID, "kind": ev.Kind, "type": ev.Type,
		"ms": strconv.FormatInt(ev.Ms, 10), "frame": strconv.Itoa(ev.Frame),
		"actor_xuid": ax, "actor_name": an, "actor_team": at, "target_xuid": tx, "target_name": tn, "target_team": tt,
		"weapon": ev.Weapon}
	if ev.Pos != nil {
		r["x"], r["y"], r["z"] = proFloat(float64(ev.Pos.X), 3), proFloat(float64(ev.Pos.Y), 3), proFloat(float64(ev.Pos.Z), 3)
		r["pos_from"] = ev.Pos.From
	}
	return r
}

// proShotRows lists the document's shots with the ledger's attribution (event `shot/<index>`) and
// the shooter's scope level at the shot.
func proShotRows(id string, doc *replay.ReplayDocument, shotEvents map[string]*ledgerEvent) []map[string]string {
	slotTracks := map[uint32][]*replay.Track{}
	for i := range doc.Tracks {
		t := &doc.Tracks[i]
		if len(t.Points) > 0 {
			slotTracks[t.Slot] = append(slotTracks[t.Slot], t)
		}
	}
	interval := doc.FrameIntervalMS
	rows := make([]map[string]string, 0, len(doc.Shots))
	for i, s := range doc.Shots {
		r := map[string]string{"match_id": id, "shot_index": strconv.Itoa(i), "slot": strconv.FormatUint(uint64(s.Slot), 10),
			"frame": strconv.Itoa(s.T), "ms": strconv.FormatInt(int64(s.T)*int64(interval)+int64(s.O), 10),
			"x": proFloat(float64(s.X), 3), "y": proFloat(float64(s.Y), 3), "weapon_id": s.Weapon}
		if ev := shotEvents[fmt.Sprintf("shot/%d", i)]; ev != nil {
			r["xuid"], r["name"], r["team"] = proPlayerCols(ev.Actor)
			r["weapon"] = ev.Weapon
			if ev.Pos != nil {
				r["z"] = proFloat(float64(ev.Pos.Z), 3)
			}
		}
		if s.H != 0 {
			r["aim_heading"] = proFloat(float64(s.H), 2)
			r["aim_pitch"] = proFloat(float64(s.P), 2)
		}
		if s.Vehicle != nil {
			r["vehicle_slot"] = strconv.FormatUint(uint64(*s.Vehicle), 10)
		} else if lvl, ok := zoomAtShot(trackAt(slotTracks[s.Slot], s.T), s.T, interval); ok {
			r["zoom_level"] = strconv.Itoa(lvl)
			r["zoomed"] = boolDigit(lvl > 0)
		}
		rows = append(rows, r)
	}
	return rows
}

// zoomAtShot is the scope level (Point.S, 0 = not scoped) of the life's last point at or before
// frame, when the life covers the frame and that point is no older than proZoomMaxAgeMs.
func zoomAtShot(t *replay.Track, frame, intervalMs int) (int, bool) {
	if t == nil || intervalMs <= 0 {
		return 0, false
	}
	if start, end := trackWindow(t); frame < start || frame > end {
		return 0, false
	}
	i := sort.Search(len(t.Points), func(i int) bool { return t.Points[i].T > frame }) - 1
	if i < 0 || (frame-t.Points[i].T)*intervalMs > proZoomMaxAgeMs {
		return 0, false
	}
	return t.Points[i].S, true
}

// lifeStats is one life's movement summary.
type lifeStats struct {
	StartMs, EndMs                 int64
	AliveS, PathH, Path3D, MovingS float64
	GapS, MaxSpeedH                float64
	Gaps                           int
}

// lifeStatsOf sums a life's movement over its points. A point with G > 0 follows a replication
// gap of G ms: the segment into it is not travelled (no distance, no speed) and its G counts as
// gap time. Distances are world units, speeds world units per second (horizontal).
func lifeStatsOf(points []replay.Point, startFrame, endFrame, intervalMs int) lifeStats {
	var s lifeStats
	if len(points) == 0 || intervalMs <= 0 {
		return s
	}
	if startFrame == 0 {
		startFrame = points[0].T
	}
	if endFrame == 0 {
		endFrame = points[len(points)-1].T
	}
	s.StartMs, s.EndMs = int64(startFrame)*int64(intervalMs), int64(endFrame)*int64(intervalMs)
	s.AliveS = float64(s.EndMs-s.StartMs) / 1000
	for i := 1; i < len(points); i++ {
		a, b := points[i-1], points[i]
		if b.G > 0 {
			s.Gaps++
			s.GapS += float64(b.G) / 1000
			continue
		}
		dt := float64(b.T-a.T) * float64(intervalMs) / 1000
		if dt <= 0 {
			continue
		}
		dx, dy, dz := float64(b.X-a.X), float64(b.Y-a.Y), float64(b.Z-a.Z)
		h := math.Hypot(dx, dy)
		s.PathH += h
		s.Path3D += math.Sqrt(dx*dx + dy*dy + dz*dz)
		if v := h / dt; v > proMovingSpeed {
			s.MovingS += dt
			if v > s.MaxSpeedH {
				s.MaxSpeedH = v
			}
		}
	}
	return s
}

func proLifeRows(id string, doc *replay.ReplayDocument) []map[string]string {
	names := map[string]string{}
	for _, p := range doc.Roster {
		names[p.XUID] = p.Name
	}
	rows := make([]map[string]string, 0, len(doc.Tracks))
	for i := range doc.Tracks {
		t := &doc.Tracks[i]
		if len(t.Points) == 0 {
			continue
		}
		s := lifeStatsOf(t.Points, t.StartFrame, t.EndFrame, doc.FrameIntervalMS)
		name := names[t.XUID]
		if name == "" {
			name = t.Bot
		}
		rows = append(rows, map[string]string{"match_id": id, "life_index": strconv.Itoa(i), "xuid": t.XUID, "name": name,
			"team": strconv.Itoa(t.Team), "slot": strconv.FormatUint(uint64(t.Slot), 10),
			"start_ms": strconv.FormatInt(s.StartMs, 10), "end_ms": strconv.FormatInt(s.EndMs, 10),
			"alive_seconds": proFloat(s.AliveS, 3), "path_distance_h": proFloat(s.PathH, 3), "path_distance_3d": proFloat(s.Path3D, 3),
			"moving_seconds": proFloat(s.MovingS, 3), "gap_seconds": proFloat(s.GapS, 3), "gap_count": strconv.Itoa(s.Gaps),
			"max_speed_h": proFloat(s.MaxSpeedH, 3), "points": strconv.Itoa(len(t.Points))})
	}
	return rows
}

// proKD is a player's kills and deaths.
type proKD struct{ Kills, Deaths int }

// proServiceKD reads each player's CoreStats kills and deaths from stats-full.json, summed over
// the player's team entries; keys are the xuid digits (a bot keeps its whole bid(...) id).
func proServiceKD(path string) (map[string]proKD, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var sf statsFull
	if err := json.Unmarshal(b, &sf); err != nil {
		return nil, err
	}
	out := map[string]proKD{}
	for _, p := range sf.Players {
		id := p.PlayerID
		if x, ok := strings.CutPrefix(id, "xuid("); ok {
			id = strings.TrimSuffix(x, ")")
		}
		kd := out[id]
		for _, ts := range p.PlayerTeamStats {
			var core struct{ Kills, Deaths int }
			if raw, ok := ts.Stats["CoreStats"]; ok && json.Unmarshal(raw, &core) == nil {
				kd.Kills += core.Kills
				kd.Deaths += core.Deaths
			}
		}
		out[id] = kd
	}
	return out, nil
}

// proValidationRows joins the ledger's kills (by actor) and deaths (by the player who died) to
// the service's counts, one row per service player.
func proValidationRows(id string, events []ledgerEvent, service map[string]proKD) []map[string]string {
	ours := map[string]proKD{}
	for _, e := range events {
		if e.Actor == nil || e.Actor.XUID == "" {
			continue
		}
		kd := ours[e.Actor.XUID]
		switch e.Kind {
		case "kill":
			kd.Kills++
		case "death":
			kd.Deaths++
		default:
			continue
		}
		ours[e.Actor.XUID] = kd
	}
	ids := make([]string, 0, len(service))
	for x := range service {
		ids = append(ids, x)
	}
	sort.Strings(ids)
	rows := make([]map[string]string, 0, len(ids))
	for _, x := range ids {
		o, s := ours[x], service[x]
		rows = append(rows, map[string]string{"match_id": id, "xuid": x,
			"kills_ours": strconv.Itoa(o.Kills), "kills_service": strconv.Itoa(s.Kills),
			"deaths_ours": strconv.Itoa(o.Deaths), "deaths_service": strconv.Itoa(s.Deaths)})
	}
	return rows
}

// proValidationSummary is the agreement of the validation rows: players whose kills match,
// whose deaths match, and both.
func proValidationSummary(rows []map[string]string) string {
	if len(rows) == 0 {
		return "no rows"
	}
	k, d, both := 0, 0, 0
	for _, r := range rows {
		km := r["kills_ours"] == r["kills_service"]
		dm := r["deaths_ours"] == r["deaths_service"]
		if km {
			k++
		}
		if dm {
			d++
		}
		if km && dm {
			both++
		}
	}
	n := float64(len(rows))
	return fmt.Sprintf("%d player rows: kills agree %d (%.1f%%), deaths agree %d (%.1f%%), both %d (%.1f%%)",
		len(rows), k, 100*float64(k)/n, d, 100*float64(d)/n, both, 100*float64(both)/n)
}

// proExtractSQL is the sqlite3 CLI script that loads the extract's tables into pros.db.
func proExtractSQL(tables []*proIndexTable) string {
	s := proIndexSQL(tables)
	// proIndexSQL ends with the index tables' own indexes; keep only this script's tables'.
	if i := strings.Index(s, "CREATE INDEX player_matches_xuid"); i >= 0 {
		s = s[:i]
	}
	s = strings.Replace(s, "`hindsight pro-index`", "`hindsight pro-extract`", 1)
	s = strings.Replace(s, "sqlite3 pros.db < build-db.sql", "sqlite3 pros.db < extract-db.sql", 1)
	for _, n := range []string{"events", "shots", "lives", "validation"} {
		s += fmt.Sprintf("CREATE INDEX %s_match ON %s(match_id);\n", n, n)
	}
	s += "CREATE INDEX events_kind ON events(kind, type);\nCREATE INDEX events_actor ON events(actor_xuid);\n" +
		"CREATE INDEX events_target ON events(target_xuid);\nCREATE INDEX shots_xuid ON shots(xuid);\nCREATE INDEX lives_xuid ON lives(xuid);\n"
	return s
}

// runProExtractSQL runs extract-db.sql against pros.db when both are there.
func runProExtractSQL(indexDir string) error {
	script, err := os.ReadFile(filepath.Join(indexDir, "extract-db.sql"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(indexDir, "pros.db")); err != nil {
		return errors.New("pros.db is not built (run pro-index)")
	}
	exe, err := exec.LookPath("sqlite3")
	if err != nil {
		return errors.New("sqlite3 is not on PATH")
	}
	cmd := exec.Command(exe, "pros.db")
	cmd.Dir = indexDir
	cmd.Stdin = bytes.NewReader(script)
	lowerChildPriority(cmd)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("sqlite3: %v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}
