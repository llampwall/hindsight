// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// pro_index_names.go — every player's gamertag for `pro-index`. The stats service names players by
// xuid only, so each match's gamertags come from its film: the player table in chunk 0 holds every
// seat's xuid and gamertag as the match had them (decfilm.ScanFilmPlayerTable). Only chunk 0 is
// read. Names are cached per match in <out>\index\gamertags.json, so a rebuild reads only the films
// it has not named yet; a film whose table does not read is left out of the cache and tried again.

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"sync"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
)

// oneChunkSource is a film source holding chunk 0 only (the decoder's Source interface).
type oneChunkSource []byte

func (s oneChunkSource) NumChunks() int             { return 1 }
func (s oneChunkSource) Chunk(int) ([]byte, error) { return s, nil }

// filmSeatNames reads a match folder's film player table: xuid (decimal) to gamertag. Nil when
// the chunk is missing or the table does not read.
func filmSeatNames(matchDir string) map[string]string {
	raw, err := os.ReadFile(filepath.Join(matchDir, "chunks", "chunk_00.bin"))
	if err != nil || len(raw) == 0 {
		return nil
	}
	film, err := decfilm.Load(oneChunkSource(raw), nil)
	if err != nil {
		return nil
	}
	table, err := decfilm.ScanFilmPlayerTable(film)
	if err != nil {
		return nil
	}
	out := map[string]string{}
	for _, s := range table.Seats {
		if s.XUID != 0 && s.Gamertag != "" {
			out[strconv.FormatUint(s.XUID, 10)] = s.Gamertag
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// matchGamertags answers each listed match's xuid-to-gamertag map, from the cache file where it
// has the match, else from the film (read on a few workers), and saves the grown cache.
func matchGamertags(matchesDir, cachePath string, ids []string, say func(string, ...any)) map[string]map[string]string {
	cache := map[string]map[string]string{}
	if b, err := os.ReadFile(cachePath); err == nil {
		_ = json.Unmarshal(b, &cache)
	}
	var todo []string
	for _, id := range ids {
		if _, ok := cache[id]; !ok {
			todo = append(todo, id)
		}
	}
	if len(todo) > 0 {
		say("gamertags: reading %d films' player tables (%d cached)", len(todo), len(ids)-len(todo))
		workers := min(4, runtime.GOMAXPROCS(0))
		var mu sync.Mutex
		var wg sync.WaitGroup
		next := make(chan string)
		read, failed := 0, 0
		for range workers {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for id := range next {
					names := filmSeatNames(filepath.Join(matchesDir, id))
					mu.Lock()
					if names != nil {
						cache[id] = names
						read++
					} else {
						failed++
					}
					mu.Unlock()
				}
			}()
		}
		for _, id := range todo {
			next <- id
		}
		close(next)
		wg.Wait()
		say("gamertags: %d films named, %d without a readable player table", read, failed)
		if b, err := json.Marshal(cache); err == nil {
			if err := writeFileAtomic(cachePath, b); err != nil {
				say("gamertags cache not saved: %v", err)
			}
		}
	}
	return cache
}

// latestGamertags answers each xuid's gamertag in the newest match that names it (a player who
// renamed is listed under his current name). seen holds, per xuid, each match's start time and
// the name the film gave.
func latestGamertags(seen map[string][]nameSeen) map[string]string {
	out := map[string]string{}
	for x, list := range seen {
		sort.Slice(list, func(i, j int) bool { return list[i].start > list[j].start })
		out[x] = list[0].name
	}
	return out
}

// nameSeen is one match's name for a player: the match's start time (ISO-8601, so it sorts as
// text) and the film's gamertag.
type nameSeen struct{ start, name string }
