// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// fetch_player.go — `fetch-player`: download another player's newest matches (the film's
// chunks and the match data, the same files `fetch` stores) into an archive outside the data
// directory, for a library of pro players' films. The archive is a match store the app can
// open (File, Match storage): <out>\matches, shared by every player fetched into it, so a match
// two of them played is stored once. Each player's run appends one JSON line per match to
// <out>\players\<gamertag>.jsonl (the outcome, the HTTP status of a failure, the seconds it
// took), and the run's progress goes to <out>\fetch-player.log as well as stdout, so an agent's
// hidden shell (whose output a GUI-subsystem build cannot reach) can follow it.
//
// The replay is not built by default: the app decodes a stored match without a current replay
// when it is opened (serve_recode.go), and a build made now goes stale at the next decoder
// schema bump. --build builds each one as `fetch` does.
//
// Rate limits: the client already paces requests (200 ms apart) and retries a 429 or 5xx twice
// within a second. A match that still fails with 429 or 5xx is retried after a growing pause
// (30 s, 60 s, 120 s, 240 s); one that fails after the last pause stops the run, naming the
// status, so the run says where the service drew the line.

package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// fetchPlayerPauses are the pauses before each retry of a match the service throttled.
var fetchPlayerPauses = []time.Duration{30 * time.Second, 60 * time.Second, 120 * time.Second, 240 * time.Second}

// serviceStatus reads a service error's HTTP status (a variable so tests fake one).
var serviceStatus = haloapi.StatusOf

// fetchPlayerPage is the service's largest history page.
const fetchPlayerPage = 25

// playerFetchLine is one match's outcome in <out>\players\<gamertag>.jsonl.
type playerFetchLine struct {
	At      string  `json:"at"`
	Player  string  `json:"player"`
	Index   int     `json:"index"` // 0 is the player's newest match
	Match   string  `json:"match"`
	Map     string  `json:"map,omitempty"`
	Mode    string  `json:"mode,omitempty"`
	Played  string  `json:"played,omitempty"`
	Outcome string  `json:"outcome"` // stored, already, unavailable, failed
	Status  int     `json:"status,omitempty"`
	Error   string  `json:"error,omitempty"`
	Retries int     `json:"retries,omitempty"`
	Seconds float64 `json:"seconds"`
}

var fileNameUnsafe = regexp.MustCompile(`[^A-Za-z0-9._ -]`)

func runFetchPlayer(args []string) error {
	fs := flag.NewFlagSet("fetch-player", flag.ContinueOnError)
	data := fs.String("data", "", dataDirHelp)
	gamertag := fs.String("gamertag", "", "the player's gamertag")
	out := fs.String("out", "", `archive folder: matches in <out>\matches, the player's log in <out>\players\<gamertag>.jsonl`)
	count := fs.Int("count", 100, "how many of the player's newest matches")
	build := fs.Bool("build", false, "also build each replay (the app builds it on open otherwise)")
	jobs := fs.Int("jobs", 1, "matches fetched at once, each with its own request pacing")
	skip := fs.Int("start", 0, "skip the player's newest N matches (reach older ones)")
	list := fs.Bool("list", false, "only log the listed matches (index, date, id, map, mode); fetch nothing")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *gamertag == "" || *out == "" || *count < 1 || *jobs < 1 {
		return errors.New("fetch-player needs --gamertag, --out, a --count and --jobs of at least 1")
	}
	dir, err := dataDirFor(*data)
	if err != nil {
		return err
	}
	root, err := store.Open(dir, filepath.Join(*out, "matches"))
	if err != nil {
		return err
	}
	playersDir := filepath.Join(*out, "players")
	if err := os.MkdirAll(playersDir, 0o755); err != nil {
		return err
	}
	logFile, err := os.OpenFile(filepath.Join(*out, "fetch-player.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer logFile.Close()
	// With no console, main points stdout at the app's server log: the progress stays in the
	// run's own log then, out of the server's.
	logw := io.Writer(logFile)
	if !strings.EqualFold(filepath.Base(os.Stdout.Name()), serverLogName) {
		logw = io.MultiWriter(os.Stdout, logFile)
	}
	var sayMu sync.Mutex
	say := func(format string, a ...any) {
		sayMu.Lock()
		defer sayMu.Unlock()
		fmt.Fprintf(logw,"%s %s\n", time.Now().Format("2006-01-02 15:04:05"), fmt.Sprintf(format, a...))
	}
	report, err := os.OpenFile(filepath.Join(playersDir, fileNameUnsafe.ReplaceAllString(*gamertag, "_")+".jsonl"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer report.Close()

	ctx := context.Background()
	// The Spartan token lasts a few hours, less than a long run: before each match the sign-in
	// is asked again (it answers the stored token while it has more than a minute left, else
	// refreshes it), and the client is remade when the token changed. The first 500-match run
	// kept one token and every request after it expired failed with HTTP 401 (2026-12-08).
	auth := authClient(dir)
	api, _, err := apiFor(ctx, auth)
	if err != nil {
		return fmt.Errorf("sign-in: %w", err)
	}
	xuid, err := api.XUIDForGamertag(ctx, *gamertag)
	if err != nil {
		return err
	}
	say("%s is xuid %s; fetching %d matches from the %d newest on into %s", *gamertag, xuid, *count, *skip, root.MatchesDir())

	history, err := playerHistory(ctx, api, xuid, *skip, *count, say)
	if err != nil {
		return err
	}
	say("history: %d matches listed", len(history))
	if *list {
		for i, m := range history {
			say("#%d %s %s %s %s", *skip+i, m.Time, m.ID, m.Map, m.Mode)
		}
		return nil
	}

	// --jobs workers each fetch one match at a time with their own client, so each has its own
	// request pacing (one shared client would hold all of them to its 5 requests a second).
	// One player's history names each match once, so no two workers fetch the same match.
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	var mu sync.Mutex // the report, the tally, the refusal count, the stop
	tally := map[string]int{}
	refused, stopped, done := 0, false, 0
	stop := func(format string, a ...any) { // under mu
		if !stopped {
			stopped = true
			say("stopped: "+format, a...)
			cancel()
		}
	}
	type item struct {
		i int
		m haloapi.Match
	}
	work := make(chan item)
	var wg sync.WaitGroup
	for w := 0; w < *jobs; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var api *haloapi.Client
			spartan := ""
			for it := range work {
				m := it.m
				line := playerFetchLine{Player: *gamertag, Index: it.i, Match: m.ID, Map: m.Map, Mode: m.Mode, Played: m.Time}
				start := time.Now()
				if matchStored(root, m.ID) {
					line.Outcome = "already"
				} else if t, err := auth.Current(runCtx); err != nil {
					mu.Lock()
					stop("sign-in: %v", err)
					mu.Unlock()
					continue
				} else {
					if t.Spartan != spartan {
						if spartan != "" {
							say("sign-in token renewed")
						}
						api, spartan = haloapi.New(nil, haloapi.DefaultEndpoints, t.Spartan, t.Clearance), t.Spartan
					}
					err := fetchPlayerMatch(runCtx, root, api, m.ID, *build, &line, say)
					switch {
					case err == nil:
						line.Outcome = "stored"
					case runCtx.Err() != nil:
						continue // the run stopped under this match: it is fetched again next run
					case errors.As(err, new(*haloapi.FilmUnavailableError)):
						line.Outcome = "unavailable"
					default:
						line.Outcome, line.Status, line.Error = "failed", serviceStatus(err), err.Error()
					}
				}
				line.At, line.Seconds = time.Now().Format(time.RFC3339), time.Since(start).Seconds()
				b, _ := json.Marshal(line)
				mu.Lock()
				_, _ = report.Write(append(b, '\n'))
				tally[line.Outcome]++
				done++
				say("[%d/%d #%d] %s %s %s (%s): %s%s in %.1fs", done, len(history), it.i, m.ID, m.Map, m.Mode, m.Time, line.Outcome, statusNote(line.Status), line.Seconds)
				if line.Outcome == "failed" && throttled(line.Status) {
					stop("the service still answers HTTP %d after %d pauses", line.Status, len(fetchPlayerPauses))
				}
				// Refused three times running (401/403 with a fresh token): every later request
				// would be too, so the run stops instead of marking the rest failed.
				if line.Outcome == "failed" && (line.Status == 401 || line.Status == 403) {
					if refused++; refused >= 3 {
						stop("HTTP %d on %d matches in a row", line.Status, refused)
					}
				} else if line.Outcome != "already" {
					refused = 0
				}
				mu.Unlock()
			}
		}()
	}
feed:
	for i, m := range history {
		select {
		case work <- item{*skip + i, m}:
		case <-runCtx.Done():
			break feed
		}
	}
	close(work)
	wg.Wait()
	say("done %s (%d jobs): %v", *gamertag, *jobs, tally)
	return nil
}

// playerHistory lists the player's newest count matches, a page of 25 at a time, pausing and
// retrying a throttled page as a match is.
func playerHistory(ctx context.Context, api *haloapi.Client, xuid string, skip, count int, say func(string, ...any)) ([]haloapi.Match, error) {
	var all []haloapi.Match
	for start := skip; start < skip+count; start += fetchPlayerPage {
		n := min(fetchPlayerPage, skip+count-start)
		var page []haloapi.Match
		err := withPauses(ctx, say, fmt.Sprintf("history page at %d", start), func() error {
			var e error
			page, e = api.Matches(ctx, xuid, start, n)
			return e
		}, nil)
		if err != nil {
			return all, fmt.Errorf("history page at %d: %w", start, err)
		}
		all = append(all, page...)
		if len(page) < n {
			break // the history ends here
		}
	}
	return all, nil
}

// fetchPlayerMatch stores one match: the film's chunks and the match data, then the replay
// when build is set.
func fetchPlayerMatch(ctx context.Context, root *store.Root, api *haloapi.Client, id string, build bool, line *playerFetchLine, say func(string, ...any)) error {
	return withPauses(ctx, say, id, func() error {
		if _, err := fetchChunks(ctx, root, api, id, func(string, int, int) {}); err != nil {
			return err
		}
		if err := fetchArtifacts(ctx, root, api, id); err != nil {
			return err
		}
		if build {
			return buildStoredInChild(ctx, root, id)
		}
		return nil
	}, &line.Retries)
}

// withPauses runs do, and while it fails with a throttling status pauses (fetchPlayerPauses)
// and runs it again; the last failure is returned.
func withPauses(ctx context.Context, say func(string, ...any), what string, do func() error, retries *int) error {
	err := do()
	for _, pause := range fetchPlayerPauses {
		if err == nil || !throttled(serviceStatus(err)) {
			return err
		}
		say("%s: HTTP %d, pausing %s", what, serviceStatus(err), pause)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(pause):
		}
		if retries != nil {
			*retries++
		}
		err = do()
	}
	return err
}

// throttled says whether a status is the service asking us to slow down (429) or failing for
// now (5xx), as opposed to a refusal a retry will not change.
func throttled(status int) bool { return status == 429 || status >= 500 }

func statusNote(status int) string {
	if status == 0 {
		return ""
	}
	return fmt.Sprintf(" (HTTP %d)", status)
}

// matchStored says whether a match's film and match data are already in the store: the stats
// file is written after every chunk is saved (fetchPipeline's order).
func matchStored(root *store.Root, id string) bool {
	p, err := root.MatchStatsPath(id)
	if err != nil {
		return false
	}
	_, err = os.Stat(p)
	return err == nil
}
