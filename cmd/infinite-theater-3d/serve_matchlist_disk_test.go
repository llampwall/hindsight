// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// TestMatchesListCacheOnDisk — the list fields survive a restart in the data directory's cache:
// a new cache at the same key answers them without reading the match's context files, and a
// new key (the match folder's time moved: a file was written into it) derives them again.
func TestMatchesListCacheOnDisk(t *testing.T) {
	root := newFakeStore(t)
	writeListMatchFiles(t, root, "abc", store.Match{
		MatchID: "abc", MapName: "Test Map", MapAssetID: "mapasset", MapModule: "moda",
		Build: "HI_1_13_0", DurationMS: 4200, ImportedAt: "2026-01-01T00:00:00Z",
	})
	ms := []store.Match{{MatchID: "abc"}}
	path := filepath.Join(root.Dir(), "cache", "matchlist.json")
	first := newMatchlistCacheAt(path)
	if e := first.entry(root, "abc", matchlistAccount{}, 1000); e == nil || e.PlaylistName != "Firefight: Slayer" {
		t.Fatalf("first derive: %+v", e)
	}
	first.save(ms)
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("cache not written: %v", err)
	}
	// The full payload loses its playlist behind the cache's back.
	if err := os.WriteFile(filepath.Join(root.MatchesDir(), "abc", "stats-full.json"), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	restarted := newMatchlistCacheAt(path)
	if e := restarted.entry(root, "abc", matchlistAccount{}, 1000); e == nil || e.PlaylistName != "Firefight: Slayer" {
		t.Fatalf("restart at the same key re-read the context files: %+v", e)
	}
	if e := restarted.entry(root, "abc", matchlistAccount{}, 1001); e == nil || e.PlaylistName != "" {
		t.Fatalf("a new key kept the cached fields: %+v", e)
	}
	// Another account on an entry read back from disk gets its own outcome, out of what was kept
	// of the payload: the match's files (emptied above) are not read again.
	restarted2 := newMatchlistCacheAt(path)
	e := restarted2.entry(root, "abc", matchlistAccount{XUID: "1"}, 1000)
	if e == nil || e.accountWant != "1" || e.PlaylistName != "Firefight: Slayer" {
		t.Fatalf("account change: %+v", e)
	}
	if got := textValue(e.AccountRow["outcome"]); got != "win" {
		t.Fatalf("outcome of the new account = %q, want win", got)
	}
}

// TestMatchlistOlderCacheAccountChange — an entry from a cache written before the outcomes were
// kept is derived again when the account changes, never answered without its outcome.
func TestMatchlistOlderCacheAccountChange(t *testing.T) {
	root := newFakeStore(t)
	writeListMatchFiles(t, root, "abc", store.Match{MatchID: "abc", MapName: "Test Map", MapModule: "moda"})
	c := newMatchlistCache()
	c.data["abc"], c.files["abc"] = matchlistEntry{PlaylistName: "Old"}, 1000
	if e, known := c.cached("abc", matchlistAccount{}, 1000); !known || e.PlaylistName != "Old" {
		t.Fatalf("same account: known=%v %+v", known, e)
	}
	e := c.entry(root, "abc", matchlistAccount{XUID: "1"}, 1000)
	if e == nil || e.PlaylistName != "Firefight: Slayer" || textValue(e.AccountRow["outcome"]) != "win" {
		t.Fatalf("another account on an older entry: %+v", e)
	}
}

// TestMatchlistNoContextLookedAtOnce — a match without context data is looked at once per folder
// time, also after a restart: with thousands of such folders every start would read them again.
func TestMatchlistNoContextLookedAtOnce(t *testing.T) {
	root := newFakeStore(t)
	path := filepath.Join(root.Dir(), "cache", "matchlist.json")
	c := newMatchlistCacheAt(path)
	if e := c.entry(root, "abc", matchlistAccount{}, 1000); e != nil {
		t.Fatalf("no context data, yet: %+v", e)
	}
	c.save([]store.Match{{MatchID: "abc"}})
	restarted := newMatchlistCacheAt(path)
	if e, known := restarted.cached("abc", matchlistAccount{XUID: "1"}, 1000); !known || e != nil {
		t.Fatalf("after a restart: known=%v %+v", known, e)
	}
	if _, known := restarted.cached("abc", matchlistAccount{}, 1001); known {
		t.Fatal("a folder written to since is not looked at again")
	}
}

// TestMatchlistReadErrorAskedAgain — a file that cannot be read (here a folder stands in its
// place) says nothing about the match: it is asked again, not kept as a match without context
// data. A drive unplugged during the first reading would otherwise cost every match its details.
func TestMatchlistReadErrorAskedAgain(t *testing.T) {
	root := newFakeStore(t)
	if err := os.Mkdir(filepath.Join(root.MatchesDir(), "abc", "stats-full.json"), 0o755); err != nil {
		t.Fatal(err)
	}
	c := newMatchlistCache()
	if e := c.entry(root, "abc", matchlistAccount{}, 1000); e != nil {
		t.Fatalf("unreadable, yet: %+v", e)
	}
	if e, known := c.cached("abc", matchlistAccount{}, 1000); known {
		t.Fatalf("a read error was kept as an answer: %+v", e)
	}
}

// TestMatchesListUsesIndexAfterRestart — the list route on a reopened store (a restart) lists
// the stored match from the index with its list fields.
func TestMatchesListUsesIndexAfterRestart(t *testing.T) {
	root := newFakeStore(t)
	writeListMatchFiles(t, root, "abc", store.Match{
		MatchID: "abc", MapName: "Test Map", MapAssetID: "mapasset", MapModule: "moda",
		Build: "HI_1_13_0", DurationMS: 4200, ImportedAt: "2026-01-01T00:00:00Z",
	})
	_ = listSummaryRows(t, newTestHandlers(root, nil))
	reopened, err := store.Open(root.Dir(), root.MatchesDir())
	if err != nil {
		t.Fatal(err)
	}
	rows := listSummaryRows(t, newTestHandlers(reopened, nil))
	if len(rows) != 1 || rows[0]["playlistName"] != "Firefight: Slayer" {
		t.Fatalf("rows after restart: %v", rows)
	}
}
