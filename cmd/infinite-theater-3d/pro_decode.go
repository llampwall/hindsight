// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// pro_decode.go — `pro-decode`: decode the pro film archive's stored matches (fetch_player.go)
// that have no current replay document. Matches are named with --match, or selected from
// <out>\index\pros.db (pro_index.go) by --player, --map and --mode through the sqlite3 CLI.
// Each decode is the app's own decode child (decodechild.go: build-replay, with the decoder's
// memory guard) at BelowNormal priority, --jobs at once. A match whose replay already records
// the current schema version (recodeReady) or whose stats-full.json is not there yet (a
// download still writing it) is skipped. Outcomes and seconds go to <out>\index\pro-decode.log.

package main

import (
	"bytes"
	"context"
	"encoding/csv"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// proLogger opens <indexDir>\<name> for appending and returns a timestamped line writer that
// also prints to stdout when this process has a console of its own.
func proLogger(indexDir, name string) (func(string, ...any), func(), error) {
	if err := os.MkdirAll(indexDir, 0o755); err != nil {
		return nil, nil, err
	}
	f, err := os.OpenFile(filepath.Join(indexDir, name), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, nil, err
	}
	w := io.Writer(f)
	if !strings.EqualFold(filepath.Base(os.Stdout.Name()), serverLogName) {
		w = io.MultiWriter(os.Stdout, f)
	}
	var mu sync.Mutex
	say := func(format string, a ...any) {
		mu.Lock()
		defer mu.Unlock()
		fmt.Fprintf(w, "%s %s\n", time.Now().Format("2006-01-02 15:04:05"), fmt.Sprintf(format, a...))
	}
	return say, func() { f.Close() }, nil
}

// proMatchList collects repeatable, comma-separated --match values.
type proMatchList []string

func (l *proMatchList) String() string { return strings.Join(*l, ",") }
func (l *proMatchList) Set(v string) error {
	for _, s := range strings.Split(v, ",") {
		if s = strings.TrimSpace(s); s != "" {
			*l = append(*l, s)
		}
	}
	return nil
}

// openProStore opens the archive's match store with the app's data directory (fetch_player.go).
func openProStore(data, out string) (*store.Root, error) {
	dir, err := dataDirFor(data)
	if err != nil {
		return nil, err
	}
	return store.Open(dir, filepath.Join(out, "matches"))
}

func runProDecode(args []string) error {
	fs := flag.NewFlagSet("pro-decode", flag.ContinueOnError)
	data := fs.String("data", "", dataDirHelp)
	out := fs.String("out", "", "archive folder (required)")
	var ids proMatchList
	fs.Var(&ids, "match", "match id (repeatable or a comma list)")
	player := fs.String("player", "", "select the matches of this tracked gamertag from index\\pros.db")
	mapSub := fs.String("map", "", "with --player: map name contains this (case-insensitive)")
	modeSub := fs.String("mode", "", "with --player: mode name contains this (case-insensitive)")
	jobs := fs.Int("jobs", 2, "decodes at once (each is a child process at BelowNormal priority)")
	limit := fs.Int("limit", 0, "decode at most N matches (0: all selected)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *out == "" {
		return errors.New("pro-decode needs --out <archive folder>")
	}
	if *jobs < 1 {
		return errors.New("pro-decode: --jobs must be at least 1")
	}
	indexDir := filepath.Join(*out, "index")
	say, closeLog, err := proLogger(indexDir, "pro-decode.log")
	if err != nil {
		return err
	}
	defer closeLog()
	if *player != "" {
		sel, err := proSelectMatches(indexDir, *player, *mapSub, *modeSub)
		if err != nil {
			return err
		}
		say("pro-decode: %d matches for player=%q map=%q mode=%q", len(sel), *player, *mapSub, *modeSub)
		ids = append(ids, sel...)
	}
	if len(ids) == 0 {
		return errors.New("pro-decode needs --match or --player")
	}
	root, err := openProStore(*data, *out)
	if err != nil {
		return err
	}
	var todo []string
	seen := map[string]bool{}
	for _, id := range ids {
		id = strings.ToLower(id)
		if seen[id] {
			continue
		}
		seen[id] = true
		if _, err := os.Stat(filepath.Join(*out, "matches", id, "stats-full.json")); err != nil {
			say("skip %s: no stats-full.json (not fetched or still downloading)", id)
			continue
		}
		if recodeReady(root, id) {
			continue
		}
		todo = append(todo, id)
		if *limit > 0 && len(todo) >= *limit {
			break
		}
	}
	say("pro-decode: %d to decode (%d selected, the rest current or skipped), %d at once", len(todo), len(seen), *jobs)
	ctx := context.Background()
	queue := make(chan string)
	var wg sync.WaitGroup
	var mu sync.Mutex
	okN, failN := 0, 0
	var secs float64
	for w := 0; w < *jobs; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for id := range queue {
				start := time.Now()
				err := buildStoredInChild(ctx, root, id)
				s := time.Since(start).Seconds()
				mu.Lock()
				if err != nil {
					failN++
					say("FAIL %s after %.1fs: %v", id, s, err)
				} else {
					okN++
					secs += s
					say("ok %s %.1fs", id, s)
				}
				mu.Unlock()
			}
		}()
	}
	for _, id := range todo {
		queue <- id
	}
	close(queue)
	wg.Wait()
	avg := 0.0
	if okN > 0 {
		avg = secs / float64(okN)
	}
	say("pro-decode: done, %d decoded (%.1fs each on average, %d at once), %d failed", okN, avg, *jobs, failN)
	return nil
}

// proSelectMatches lists the match ids of a tracked gamertag from pros.db, newest first,
// filtered by map and mode name substrings.
func proSelectMatches(indexDir, gamertag, mapSub, modeSub string) ([]string, error) {
	exe, err := exec.LookPath("sqlite3")
	if err != nil {
		return nil, errors.New("sqlite3 is not on PATH")
	}
	q := "SELECT m.match_id FROM players p JOIN player_matches pm ON pm.xuid = p.xuid JOIN matches m ON m.match_id = pm.match_id" +
		" WHERE lower(p.gamertag) = lower(" + sqlQuote(gamertag) + ")"
	if mapSub != "" {
		q += " AND m.map_name LIKE " + sqlQuote("%"+mapSub+"%")
	}
	if modeSub != "" {
		q += " AND m.mode_name LIKE " + sqlQuote("%"+modeSub+"%")
	}
	q += " ORDER BY m.start_time DESC;"
	cmd := exec.Command(exe, "-csv", "pros.db", q)
	cmd.Dir = indexDir
	lowerChildPriority(cmd)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	b, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("sqlite3: %v: %s", err, strings.TrimSpace(stderr.String()))
	}
	recs, err := csv.NewReader(bytes.NewReader(b)).ReadAll()
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(recs))
	for _, r := range recs {
		if len(r) > 0 && r[0] != "" {
			ids = append(ids, r[0])
		}
	}
	return ids, nil
}

// sqlQuote is a SQL string literal.
func sqlQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

// proFloat formats a number for the CSV tables (no trailing zeros).
func proFloat(v float64, prec int) string { return strconv.FormatFloat(v, 'f', prec, 64) }
