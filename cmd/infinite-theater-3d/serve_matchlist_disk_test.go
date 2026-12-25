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
	// An account change on an entry read back from disk (no payload kept) derives it again
	// rather than answering another account's outcome.
	restarted2 := newMatchlistCacheAt(path)
	if e := restarted2.entry(root, "abc", matchlistAccount{Name: "SomeoneElse"}, 1000); e == nil || e.accountName != "SomeoneElse" {
		t.Fatalf("account change: %+v", e)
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
