// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// pro_report.go — `pro-report`: the pro film archive's first analyses, each one command over
// <out>\index\pros.db (read through the sqlite3 CLI) and the decoded replays.
//
//   - heatmap --player <gt> --map <substr> [--mode <substr>] [--out <png>]: the player's KILL
//     places (the killer's own track point at the kill frame, read from the decoded replay,
//     because a kill row's x,y,z is the VICTIM's: serve_ledger_places.go `place`) and DEATH
//     places (the death row's x,y,z, the player's own track point), each as a Gaussian density
//     over the map's calibrated top-down image (himap.CuitCarteNative with the map's objective
//     anchors, as build-mesh resolves them), plus a side-by-side PNG and a by-callout CSV.
//   - speed --player <gt> --mode <substr>: mean horizontal speed from the decoded tracks,
//     matchmaking and customs apart and together (proSpeedOf states the method).
//
// Matches whose validation row for the player disagrees with the stats service on kills or
// deaths are left out and counted. Everything is logged to <out>\reports\pro-report.log.

package main

import (
	"bytes"
	"encoding/csv"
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

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// proSpeedCap is the horizontal speed (world units per second) above which a track segment is
// not counted as movement: a teleporter, a respawn-like jump or a decode jump. INFERRED value:
// the Library's decoded on-foot speeds are 2.6 wu/s running and 2.6 x 1.11 = 2.886 wu/s
// sprinting (bipd +0x1510, sasp +0xcc, verified against films); slides, thrusters, grapples
// and falls go faster for moments, so the cap is set generously at about 3.5x sprint.
const proSpeedCap = 10.0

// proReportMatch is one selected match.
type proReportMatch struct {
	ID, Start, Mode, Map string
	Custom               bool
}

func runProReport(args []string) error {
	if len(args) == 0 {
		return errors.New("pro-report: heatmap or speed")
	}
	switch args[0] {
	case "heatmap":
		return runProReportHeatmap(args[1:])
	case "speed":
		return runProReportSpeed(args[1:])
	}
	return fmt.Errorf("pro-report: unknown report %q (heatmap, speed)", args[0])
}

// proSQLRows runs one query on <indexDir>\pros.db and returns its rows by column name.
func proSQLRows(indexDir, q string) ([]map[string]string, error) {
	exe, err := exec.LookPath("sqlite3")
	if err != nil {
		return nil, errors.New("sqlite3 is not on PATH")
	}
	cmd := exec.Command(exe, "-header", "-csv", "pros.db", q)
	cmd.Dir = indexDir
	lowerChildPriority(cmd)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	b, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("sqlite3: %v: %s", err, strings.TrimSpace(stderr.String()))
	}
	recs, err := csv.NewReader(bytes.NewReader(b)).ReadAll()
	if err != nil || len(recs) == 0 {
		return nil, err
	}
	out := make([]map[string]string, 0, len(recs)-1)
	for _, r := range recs[1:] {
		row := map[string]string{}
		for i, c := range recs[0] {
			if i < len(r) {
				row[c] = r[i]
			}
		}
		out = append(out, row)
	}
	return out, nil
}

// proPlayerXUID resolves a tracked gamertag.
func proPlayerXUID(indexDir, gamertag string) (string, string, error) {
	rows, err := proSQLRows(indexDir, "SELECT xuid, gamertag FROM players WHERE lower(gamertag) = lower("+sqlQuote(gamertag)+")")
	if err != nil {
		return "", "", err
	}
	if len(rows) == 0 {
		return "", "", fmt.Errorf("no player %q in pros.db", gamertag)
	}
	return rows[0]["xuid"], rows[0]["gamertag"], nil
}

// proReportMatches selects the player's extracted matches by map and mode substrings, and
// splits off those whose validation row disagrees with the service on kills or deaths.
func proReportMatches(indexDir, xuid, mapSub, modeSub string) (keep []proReportMatch, excluded []string, err error) {
	q := "SELECT m.match_id, m.start_time, m.mode_name, m.map_name, m.is_custom, v.kills_ours, v.kills_service, v.deaths_ours, v.deaths_service" +
		" FROM matches m JOIN validation v ON v.match_id = m.match_id AND v.xuid = " + sqlQuote(xuid) +
		" WHERE lower(m.map_name) LIKE lower(" + sqlQuote("%"+mapSub+"%") + ") AND lower(m.mode_name) LIKE lower(" + sqlQuote("%"+modeSub+"%") + ")" +
		" ORDER BY m.start_time"
	rows, err := proSQLRows(indexDir, q)
	if err != nil {
		return nil, nil, err
	}
	for _, r := range rows {
		if r["kills_ours"] != r["kills_service"] || r["deaths_ours"] != r["deaths_service"] {
			excluded = append(excluded, r["match_id"])
			continue
		}
		keep = append(keep, proReportMatch{ID: r["match_id"], Start: r["start_time"], Mode: r["mode_name"], Map: r["map_name"], Custom: r["is_custom"] == "1"})
	}
	return keep, excluded, nil
}

// proLoadDoc reads a match's decoded replay document.
func proLoadDoc(root *store.Root, id string) (*replay.ReplayDocument, error) {
	raw, err := root.LoadReplay(id)
	if err != nil {
		return nil, err
	}
	return decodeReplayDocument(raw)
}

// proXUIDTracks are the document's lives of one player, with points.
func proXUIDTracks(doc *replay.ReplayDocument, xuid string) []*replay.Track {
	var out []*replay.Track
	for i := range doc.Tracks {
		if t := &doc.Tracks[i]; t.XUID == xuid && len(t.Points) > 0 {
			out = append(out, t)
		}
	}
	return out
}

// proSpeed sums movement over track segments.
type proSpeed struct {
	ObservedS, Dist         float64 // time and horizontal distance of the kept segments
	MovingS, MovingDist     float64 // the kept segments faster than proMovingSpeed
	GapS                    float64 // replication gaps (not travelled, not timed)
	CappedS, CappedDist     float64 // segments faster than the cap (removed)
	Segments, CappedSegment int
}

func (a *proSpeed) add(b proSpeed) {
	a.ObservedS += b.ObservedS
	a.Dist += b.Dist
	a.MovingS += b.MovingS
	a.MovingDist += b.MovingDist
	a.GapS += b.GapS
	a.CappedS += b.CappedS
	a.CappedDist += b.CappedDist
	a.Segments += b.Segments
	a.CappedSegment += b.CappedSegment
}

// proSpeedOf measures one life. A point with G > 0 follows a replication gap: its segment is
// skipped and G counts as gap time. A segment faster than speedCap (horizontal, world units per
// second) is removed with its time. A kept segment faster than movingSpeed is moving.
func proSpeedOf(points []replay.Point, intervalMs int, speedCap, movingSpeed float64) proSpeed {
	var s proSpeed
	if intervalMs <= 0 {
		return s
	}
	for i := 1; i < len(points); i++ {
		a, b := points[i-1], points[i]
		if b.G > 0 {
			s.GapS += float64(b.G) / 1000
			continue
		}
		dt := float64(b.T-a.T) * float64(intervalMs) / 1000
		if dt <= 0 {
			continue
		}
		h := math.Hypot(float64(b.X-a.X), float64(b.Y-a.Y))
		v := h / dt
		if v > speedCap {
			s.CappedS += dt
			s.CappedDist += h
			s.CappedSegment++
			continue
		}
		s.Segments++
		s.ObservedS += dt
		s.Dist += h
		if v > movingSpeed {
			s.MovingS += dt
			s.MovingDist += h
		}
	}
	return s
}

func runProReportSpeed(args []string) error {
	fs := flag.NewFlagSet("pro-report speed", flag.ContinueOnError)
	data := fs.String("data", "", dataDirHelp)
	out := fs.String("out", "", "archive folder (required)")
	player := fs.String("player", "", "tracked gamertag")
	modeSub := fs.String("mode", "", "mode name contains this (case-insensitive)")
	mapSub := fs.String("map", "", "map name contains this (case-insensitive)")
	speedCap := fs.Float64("cap", proSpeedCap, "segments faster than this (world units/s, horizontal) are removed")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *out == "" {
		return errors.New("pro-report speed needs --out <archive folder>")
	}
	indexDir := filepath.Join(*out, "index")
	reports := filepath.Join(*out, "reports")
	say, closeLog, err := proLogger(reports, "pro-report.log")
	if err != nil {
		return err
	}
	defer closeLog()
	root, err := openProStore(*data, *out)
	if err != nil {
		return err
	}
	xuid, gt, err := proPlayerXUID(indexDir, *player)
	if err != nil {
		return err
	}
	matches, excluded, err := proReportMatches(indexDir, xuid, *mapSub, *modeSub)
	if err != nil {
		return err
	}
	var mm, cu proSpeed
	nMM, nCU, failed := 0, 0, 0
	maps := map[string]int{}
	for _, m := range matches {
		doc, err := proLoadDoc(root, m.ID)
		if err != nil {
			failed++
			say("speed: %s not read: %v", m.ID, err)
			continue
		}
		var s proSpeed
		for _, t := range proXUIDTracks(doc, xuid) {
			s.add(proSpeedOf(t.Points, doc.FrameIntervalMS, *speedCap, proMovingSpeed))
		}
		maps[m.Map]++
		if m.Custom {
			cu.add(s)
			nCU++
		} else {
			mm.add(s)
			nMM++
		}
	}
	var all proSpeed
	all.add(mm)
	all.add(cu)
	lines := []string{
		fmt.Sprintf("pro-report speed: %s, mode contains %q, map contains %q", gt, *modeSub, *mapSub),
		fmt.Sprintf("matches: %d read (%d matchmaking, %d customs), %d excluded (kills/deaths disagree with the service), %d not readable",
			nMM+nCU, nMM, nCU, len(excluded), failed),
		fmt.Sprintf("maps: %s", proCounts(maps)),
		fmt.Sprintf("method: horizontal track segments of the decoded replay; gap segments skipped; segments over %.1f wu/s removed (INFERRED cap); moving = segment over %.1f wu/s; 1 wu = 3.048 m INFERRED",
			*speedCap, proMovingSpeed),
		proSpeedLine("matchmaking", mm),
		proSpeedLine("customs", cu),
		proSpeedLine("combined", all),
	}
	csvRows := [][]string{{"split", "matches", "observed_s", "distance_wu", "mean_speed_wu_s", "mean_speed_m_s", "moving_s", "mean_moving_speed_wu_s",
		"mean_moving_speed_m_s", "moving_share", "gap_s", "capped_s", "capped_distance_wu", "capped_share_of_distance"}}
	for _, r := range []struct {
		name string
		n    int
		s    proSpeed
	}{{"matchmaking", nMM, mm}, {"customs", nCU, cu}, {"combined", nMM + nCU, all}} {
		mean, moving, share := proSpeedMeans(r.s)
		csvRows = append(csvRows, []string{r.name, strconv.Itoa(r.n), proFloat(r.s.ObservedS, 1), proFloat(r.s.Dist, 1), proFloat(mean, 3), proFloat(mean*3.048, 3),
			proFloat(r.s.MovingS, 1), proFloat(moving, 3), proFloat(moving*3.048, 3), proFloat(share, 4), proFloat(r.s.GapS, 1),
			proFloat(r.s.CappedS, 2), proFloat(r.s.CappedDist, 1), proFloat(r.s.CappedDist/math.Max(r.s.Dist+r.s.CappedDist, 1e-9), 4)})
	}
	base := filepath.Join(reports, "speed-"+proSlug(gt)+"-"+proSlug(*modeSub))
	if err := proWriteCSV(base+".csv", csvRows); err != nil {
		return err
	}
	if err := os.WriteFile(base+".txt", []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
		return err
	}
	for _, l := range lines {
		say("%s", l)
	}
	say("wrote %s.csv and .txt", base)
	return nil
}

func proSpeedMeans(s proSpeed) (mean, moving, share float64) {
	if s.ObservedS > 0 {
		mean = s.Dist / s.ObservedS
		share = s.MovingS / s.ObservedS
	}
	if s.MovingS > 0 {
		moving = s.MovingDist / s.MovingS
	}
	return
}

func proSpeedLine(name string, s proSpeed) string {
	mean, moving, share := proSpeedMeans(s)
	return fmt.Sprintf("%s: mean %.3f wu/s (%.2f m/s) over %.0f s alive and observed; while moving %.3f wu/s (%.2f m/s); moving %.1f%% of the time; cap removed %.1f wu of %.1f (%.2f%%) in %d segments, gaps %.0f s",
		name, mean, mean*3.048, s.ObservedS, moving, moving*3.048, 100*share, s.CappedDist, s.Dist+s.CappedDist,
		100*s.CappedDist/math.Max(s.Dist+s.CappedDist, 1e-9), s.CappedSegment, s.GapS)
}

func proCounts(m map[string]int) string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s %d", k, m[k]))
	}
	return strings.Join(parts, ", ")
}

func proSlug(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
		default:
			if b.Len() > 0 && !strings.HasSuffix(b.String(), "-") {
				b.WriteByte('-')
			}
		}
	}
	return strings.TrimSuffix(b.String(), "-")
}

func proWriteCSV(path string, rows [][]string) error {
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	if err := w.WriteAll(rows); err != nil {
		return err
	}
	return os.WriteFile(path, buf.Bytes(), 0o644)
}
