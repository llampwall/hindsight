// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_ledger_cache.go — THE BUILT LEDGER, KEPT. Every `events` call and every jump of the
// viewer's event finder asks the ledger route, and building the answer from the store (load the
// replay, decode the served document, build the context, build every event) cost about 850 ms a
// request on a full arena match (12,569 events: 479 ms decode, 370 ms build, most of it the zoom
// spans). The route now builds each match's ledger once and answers every later ask from memory,
// before the window and the filters, which run on each request's own copy.
//
// THE KEY is everything the build reads, never the app build or its version:
//   - the replay document: its revision-named file (`replay.<rev>.json.gz`), size and mtime;
//   - every other file of the match the served document (replayWithEnrichments) and the context
//     (buildContext) open: match.json, stats.json, stats-full.json, map.mvar, chunks/chunk_00.bin
//     (the declared mode), the game variant (gamevariant/manifest.json and every
//     gamevariant/engine/*.bin), the revision-named events.json and kill-details.json, skill.json,
//     playlist.json and map-mode-pair.json;
//   - the data directory's files the context's highlight events are dressed from: the medal
//     catalog (medals/metadata.json) and the weapon icon index (weaponicons.OutDir/index.json);
//   - the weapon label catalog's revision (labelCatalogRevision: a hash of the tables
//     enrichWeaponLabels reads, computed once when the handlers are made);
//   - ledgerRevision, this builder's own revision.
// Each part is a stat (name, size, mtime), no read. What the build reads that is not keyed, and
// why: the map's preview image and the rank badges (header and scoreboard fields the ledger never
// reads); the game's Forge module (the served document is already kept per process on its five
// stamp files, servedDocInputsStamp, so the module cannot change it before a restart either).
//
// THE CACHE keeps the last ledgerCacheMatches matches asked (LRU by match), each in its two
// variants (with and without the hand spans, `kind=hand`). A key that changed drops the match's
// variants (and is noted as work redone). Asks for one key while its build runs wait on that
// build (single flight). A failed build is not kept.
//
// NO MUTATION: the cached response is never written after it is stored. `window` and `filter`
// compact the events in place and reassign Counts and Types, and the handler appends to Notes,
// so each request gets ledgerResponse.served(): a fresh events slice, fresh Counts, Types and
// Notes. The events' own fields (facts maps, players, positions) are only read on the way out.

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// ledgerRevision is the ledger builder's revision, part of the cache key: BUMP IT whenever the
// ledger's output changes for the same stored files (a new kind, a changed rule, a new fact), or
// a running server keeps answering the old ledger for a match it already built. (A new app build
// restarts the server and empties the cache anyway; the bump keeps the key honest.)
const ledgerRevision = 2 // 2: shot facts carry secondBarrel

// ledgerCacheMatches is how many matches the cache keeps: the one open and the one before.
const ledgerCacheMatches = 2

// ledgerMatchFiles are the match folder's files the build opens besides the replay document
// (variantPath resolves the revision-named ones: events.json, kill-details.json).
var ledgerMatchFiles = []string{
	"match.json", "stats.json", "stats-full.json", "map.mvar", filepath.Join("chunks", "chunk_00.bin"),
	filepath.Join("gamevariant", "manifest.json"), "events.json", "kill-details.json",
	"skill.json", "playlist.json", "map-mode-pair.json",
}

// ledgerInputsKey is the cache key of a match's ledger, both variants: the stat of every file
// the build reads, the label catalog's revision and the builder's revision. ok=false when the
// replay document is not there: nothing to key (the build answers the error, uncached).
func ledgerInputsKey(root *store.Root, id, labelRev string, revision int) (string, bool) {
	replayPath, err := root.MatchReplayPath(id)
	if err != nil {
		return "", false
	}
	info, err := os.Stat(replayPath)
	if err != nil {
		return "", false
	}
	var b strings.Builder
	fmt.Fprintf(&b, "ledger r%d;labels %s;", revision, labelRev)
	fmt.Fprintf(&b, "%s:%d:%d;", filepath.Base(replayPath), info.Size(), info.ModTime().UnixNano())
	stat := func(name, path string) {
		if info, err := os.Stat(path); err == nil {
			fmt.Fprintf(&b, "%s:%s:%d:%d;", name, filepath.Base(path), info.Size(), info.ModTime().UnixNano())
		} else {
			fmt.Fprintf(&b, "%s:-;", name)
		}
	}
	for _, name := range ledgerMatchFiles {
		stat(name, variantPath(root, id, name))
	}
	engine := filepath.Join(matchGameVariantDir(root, id), "engine")
	if entries, err := os.ReadDir(engine); err == nil {
		var names []string
		for _, e := range entries {
			if !e.IsDir() && filepath.Ext(e.Name()) == ".bin" {
				names = append(names, e.Name())
			}
		}
		sort.Strings(names)
		for _, n := range names {
			stat("engine/"+n, filepath.Join(engine, n))
		}
	}
	stat("medals", filepath.Join(root.Dir(), "medals", "metadata.json"))
	stat("weaponIcons", filepath.Join(weaponicons.OutDir(root.Dir()), "index.json"))
	return b.String(), true
}

// labelCatalogRevision hashes what enrichWeaponLabels reads from the catalog (the family label
// table with its icons, the family keys, tints, roles and impacts). The catalog is built from
// tables embedded in the binary, so it is computed once.
func labelCatalogRevision(cat weaponsCatalog) string {
	raw, err := json.Marshal(struct {
		Labels      any
		FamilyToKey map[string]string
		ShotImpacts map[string]bool
		ShotTints   map[string]string
		Roles       map[string]string
	}{cat.LabelCatalog, cat.FamilyToKey, cat.ShotImpacts, cat.ShotTints, cat.Roles})
	if err != nil {
		raw = fmt.Appendf(nil, "%v", cat)
	}
	sum := sha256.Sum256(raw)
	return fmt.Sprintf("%x", sum[:8])
}

// ledgerFlight is one build of one variant: waiters block on done, then read out or err.
type ledgerFlight struct {
	done chan struct{}
	out  ledgerResponse
	err  error
	// waiting counts the asks that joined the build while it ran (read by the tests).
	waiting int
}

// ledgerMatch is one match's cached variants under one key.
type ledgerMatch struct {
	id, key  string
	variants map[bool]*ledgerFlight // by hands
}

// ledgerCache is the route's cache: matches most recently asked first.
type ledgerCache struct {
	mu      sync.Mutex
	size    int
	matches []*ledgerMatch
}

func newLedgerCache(size int) *ledgerCache { return &ledgerCache{size: size} }

// ledgerBuilt is the server's ledger cache.
var ledgerBuilt = newLedgerCache(ledgerCacheMatches)

// ledgerOutcome says how an ask was answered.
type ledgerOutcome struct {
	// hit: no build ran for this ask (a stored ledger, or a build another ask had started).
	hit bool
	// replaced: the match was cached under another key, now dropped (its files changed).
	replaced bool
}

// get answers the ledger of (id, key, hands): the stored one, the one being built, or a new build
// by build. The returned response is the cached value itself: callers take served() before any
// change. A waiter gives up when its own ctx ends. rekey (nil: none) restates the key after the
// build: a match whose files changed while it was built is answered but not kept, and its entry is
// dropped so the next ask builds fresh without counting as work redone.
func (c *ledgerCache) get(ctx context.Context, id, key string, hands bool, build func() (ledgerResponse, error), rekey func() string) (ledgerResponse, ledgerOutcome, error) {
	var o ledgerOutcome
	c.mu.Lock()
	m := c.touch(id)
	if m == nil || m.key != key {
		o.replaced = m != nil
		if m == nil {
			m = &ledgerMatch{id: id}
			c.matches = append([]*ledgerMatch{m}, c.matches...)
			if len(c.matches) > c.size {
				c.matches = c.matches[:c.size]
			}
		}
		m.key, m.variants = key, map[bool]*ledgerFlight{}
	}
	if f := m.variants[hands]; f != nil {
		f.waiting++
		c.mu.Unlock()
		select {
		case <-f.done:
		case <-ctx.Done():
			return ledgerResponse{}, o, ctx.Err()
		}
		o.hit = true
		return f.out, o, f.err
	}
	f := &ledgerFlight{done: make(chan struct{})}
	m.variants[hands] = f
	c.mu.Unlock()

	// Whatever ends the build (an answer, an error, a panic net/http recovers for this request), the
	// flight is closed and a failure is never kept, so no later ask waits on it forever.
	finished := false
	defer func() {
		if !finished {
			f.err = errLedgerBuildPanicked
			c.drop(m, hands, f, false)
			close(f.done)
		}
	}()
	f.out, f.err = build()
	finished = true
	switch {
	case f.err != nil:
		// Never keep a failure: the next ask builds again.
		c.drop(m, hands, f, false)
	case rekey != nil && rekey() != key:
		// Built while its files were being written: answered, never kept under either key.
		c.drop(m, hands, f, true)
	}
	close(f.done)
	return f.out, o, f.err
}

// errLedgerBuildPanicked is a shared build's answer to its waiters when the build panicked.
var errLedgerBuildPanicked = errors.New("the ledger build failed (panic)")

// drop removes flight f of (m, hands); whole also forgets the match, so its next ask is a first build.
func (c *ledgerCache) drop(m *ledgerMatch, hands bool, f *ledgerFlight, whole bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if m.variants[hands] == f {
		delete(m.variants, hands)
	}
	if whole {
		for i, x := range c.matches {
			if x == m {
				c.matches = append(c.matches[:i], c.matches[i+1:]...)
				break
			}
		}
	}
}

// touch moves the match to the front and returns it, nil when it is not cached. Under c.mu.
func (c *ledgerCache) touch(id string) *ledgerMatch {
	for i, m := range c.matches {
		if m.id == id {
			copy(c.matches[1:i+1], c.matches[:i])
			c.matches[0] = m
			return m
		}
	}
	return nil
}

// served is a request's own copy of a cached response: window, filter and the notes write only
// to it. The events are copied by value into a fresh slice; their facts, players and positions
// are shared and only read.
func (l ledgerResponse) served() ledgerResponse {
	out := l
	out.Events = append([]ledgerEvent(nil), l.Events...)
	out.Counts = map[string]int{}
	out.Types = nil
	out.Notes = append([]string(nil), l.Notes...)
	return out
}
