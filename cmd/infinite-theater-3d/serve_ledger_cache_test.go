// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// ledgerCountingBuild is a build of the synthetic game-winner ledger that counts its runs.
func ledgerCountingBuild(n *atomic.Int32, hands bool) func() (ledgerResponse, error) {
	return func() (ledgerResponse, error) {
		n.Add(1)
		doc, events, t0 := ledgerGameWinner()
		return buildLedgerAsked(doc, events, t0, nil, hands), nil
	}
}

// A second ask with the same key is a hit and builds nothing; the other variant is its own build.
func TestLedgerCacheHitBuildsNothing(t *testing.T) {
	c := newLedgerCache(2)
	var n atomic.Int32
	if _, o, err := c.get("a1", "k", false, ledgerCountingBuild(&n, false)); err != nil || o.hit {
		t.Fatalf("first ask: hit %v err %v", o.hit, err)
	}
	if _, o, err := c.get("a1", "k", false, ledgerCountingBuild(&n, false)); err != nil || !o.hit {
		t.Fatalf("second ask: hit %v err %v", o.hit, err)
	}
	if n.Load() != 1 {
		t.Fatalf("builds = %d, want 1", n.Load())
	}
	if _, o, _ := c.get("a1", "k", true, ledgerCountingBuild(&n, true)); o.hit || n.Load() != 2 {
		t.Fatalf("hands variant: hit %v builds %d", o.hit, n.Load())
	}
}

// A failed build is not kept: the next ask builds again.
func TestLedgerCacheDoesNotKeepErrors(t *testing.T) {
	c := newLedgerCache(2)
	var n atomic.Int32
	fail := func() (ledgerResponse, error) { n.Add(1); return ledgerResponse{}, errors.New("no") }
	for range 2 {
		if _, _, err := c.get("a1", "k", false, fail); err == nil {
			t.Fatal("want the error")
		}
	}
	if n.Load() != 2 {
		t.Fatalf("builds = %d, want 2", n.Load())
	}
}

// ledgerTestMatch writes a synthetic replay document (and a summary) into a temp store.
func ledgerTestMatch(t *testing.T) (*store.Root, string, string) {
	t.Helper()
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	id := "0123abcd"
	path, err := root.MatchReplayWritePath(id)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("doc"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(variantPath(root, id, "match.json"), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	return root, id, path
}

// The key changes, and the cache rebuilds, when the replay file's mtime or size changes, when a
// file the context reads appears, and when ledgerRevision or the label catalog changes.
func TestLedgerCacheKeyMissesOnChangedInputs(t *testing.T) {
	root, id, path := ledgerTestMatch(t)
	key := func(rev int) string {
		k, ok := ledgerInputsKey(root, id, "labels1", rev)
		if !ok {
			t.Fatal("no key for a stored replay")
		}
		return k
	}
	c := newLedgerCache(2)
	var n atomic.Int32
	ask := func(k string) ledgerOutcome {
		_, o, err := c.get(id, k, false, ledgerCountingBuild(&n, false))
		if err != nil {
			t.Fatal(err)
		}
		return o
	}
	base := key(ledgerRevision)
	if base != key(ledgerRevision) {
		t.Fatal("the key is not stable")
	}
	ask(base)
	if o := ask(key(ledgerRevision)); !o.hit {
		t.Fatal("same files: want a hit")
	}
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(path, later, later); err != nil {
		t.Fatal(err)
	}
	touched := key(ledgerRevision)
	if touched == base {
		t.Fatal("mtime touched, key unchanged")
	}
	if o := ask(touched); o.hit || !o.replaced {
		t.Fatalf("mtime touched: %+v", o)
	}
	if err := os.WriteFile(path, []byte("longer doc"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, later, later); err != nil { // same mtime: the size alone must miss
		t.Fatal(err)
	}
	resized := key(ledgerRevision)
	if resized == touched {
		t.Fatal("size changed, key unchanged")
	}
	if o := ask(resized); o.hit {
		t.Fatal("size changed: want a build")
	}
	if err := os.WriteFile(variantPath(root, id, "events.json"), []byte("[]"), 0o644); err != nil {
		t.Fatal(err)
	}
	withEvents := key(ledgerRevision)
	if withEvents == resized {
		t.Fatal("events.json appeared, key unchanged")
	}
	if o := ask(key(ledgerRevision + 1)); o.hit {
		t.Fatal("revision bumped: want a build")
	}
	if k, _ := ledgerInputsKey(root, id, "labels2", ledgerRevision); k == withEvents {
		t.Fatal("label catalog changed, key unchanged")
	}
	if n.Load() != 4 {
		t.Fatalf("builds = %d, want 4", n.Load())
	}
	if _, ok := ledgerInputsKey(root, "0123abce", "labels1", ledgerRevision); ok {
		t.Fatal("a match without a replay document has a key")
	}
}

// Filtered asks on the cached ledger answer byte for byte what the uncached path answers, in any
// order: no ask changes what the next one reads.
func TestLedgerCacheServesWhatTheBuildServes(t *testing.T) {
	c := newLedgerCache(2)
	var n atomic.Int32
	uncached := func(q string) []byte {
		r := httptest.NewRequest("GET", "/api/matches/x/ledger"+q, nil)
		from, to, err := ledgerWindow(r)
		if err != nil {
			t.Fatal(err)
		}
		doc, events, t0 := ledgerGameWinner()
		out := buildLedgerAsked(doc, events, t0, nil, false)
		if len(ledgerFilterOf(r).kinds) == 0 {
			out.Notes = append(out.Notes, "hand: weapon-in-hand spans are built only when asked (kind=hand)")
		}
		out.MatchID = "x"
		out.window(from, to)
		out.filter(ledgerFilterOf(r))
		raw, _ := json.Marshal(out)
		return raw
	}
	cached := func(q string) []byte {
		r := httptest.NewRequest("GET", "/api/matches/x/ledger"+q, nil)
		from, to, _ := ledgerWindow(r)
		built, _, err := c.get("x", "k", false, ledgerCountingBuild(&n, false))
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(serveLedger(built, "x", from, to, ledgerFilterOf(r), false))
		return raw
	}
	for _, q := range []string{"?kind=zoom", "?kind=shot&player=" + ledgerBC0R, "?kind=zoom", "", "?fromMs=434000&toMs=436000", "?kind=shot&player=" + ledgerBC0R} {
		if want, got := uncached(q), cached(q); !bytes.Equal(want, got) {
			t.Fatalf("%q:\nuncached %s\ncached   %s", q, want, got)
		}
	}
	if n.Load() != 1 {
		t.Fatalf("builds = %d, want 1", n.Load())
	}
}

// Concurrent asks for one key while it builds wait on that one build.
func TestLedgerCacheSingleFlight(t *testing.T) {
	c := newLedgerCache(2)
	var n atomic.Int32
	release, started := make(chan struct{}), make(chan struct{})
	build := func() (ledgerResponse, error) {
		n.Add(1)
		close(started)
		<-release
		return ledgerResponse{MatchID: "a1", Events: []ledgerEvent{{ID: "shot/0"}}}, nil
	}
	const asks = 8
	var wg sync.WaitGroup
	got := make([]ledgerResponse, asks)
	wg.Add(1)
	go func() { defer wg.Done(); got[0], _, _ = c.get("a1", "k", false, build) }()
	<-started
	for i := 1; i < asks; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); got[i], _, _ = c.get("a1", "k", false, build) }()
	}
	// Release only once every other ask has joined the running build.
	deadline := time.Now().Add(5 * time.Second)
	for {
		c.mu.Lock()
		waiting := c.matches[0].variants[false].waiting
		c.mu.Unlock()
		if waiting == asks-1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("only %d asks joined", waiting)
		}
		time.Sleep(time.Millisecond)
	}
	close(release)
	wg.Wait()
	if n.Load() != 1 {
		t.Fatalf("builds = %d, want 1", n.Load())
	}
	for i, r := range got {
		if len(r.Events) != 1 {
			t.Fatalf("ask %d got %+v", i, r)
		}
	}
}

// A third match evicts the least recently asked.
func TestLedgerCacheEvictsLeastRecentlyAsked(t *testing.T) {
	c := newLedgerCache(2)
	var n atomic.Int32
	ask := func(id string) bool {
		_, o, err := c.get(id, "k", false, ledgerCountingBuild(&n, false))
		if err != nil {
			t.Fatal(err)
		}
		return o.hit
	}
	ask("a1")
	ask("b2")
	if !ask("a1") { // a1 is now the most recent: b2 is the oldest
		t.Fatal("a1: want a hit")
	}
	ask("c3") // evicts b2
	if !ask("a1") {
		t.Fatal("a1 evicted, want b2 evicted")
	}
	if ask("b2") {
		t.Fatal("b2 still cached")
	}
	if n.Load() != 4 {
		t.Fatalf("builds = %d, want 4", n.Load())
	}
}
