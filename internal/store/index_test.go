// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package store

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

// listFromFolders is the listing before the index: every match.json (and stats-full.json for
// the map version) read from its folder. The index must give exactly this.
func listFromFolders(t *testing.T, r *Root) []Match {
	t.Helper()
	entries, err := os.ReadDir(r.MatchesDir())
	if err != nil {
		t.Fatal(err)
	}
	var out []Match
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(r.MatchesDir(), e.Name(), "match.json"))
		if err != nil {
			continue
		}
		var m Match
		if json.Unmarshal(raw, &m) != nil {
			continue
		}
		m.MapAssetVersion = matchMapVersion(filepath.Join(r.MatchesDir(), e.Name()), m.MapAssetID)
		out = append(out, m)
	}
	sortMatches(out)
	return out
}

// fixtureStore is a store of n matches: summaries, full stats with a map version on every
// other one, a folder still being fetched (no summary) and one with an unreadable summary.
func fixtureStore(t *testing.T, n int) *Root {
	t.Helper()
	r, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < n; i++ {
		id := fmt.Sprintf("%08x-0000-0000-0000-000000000000", i+1)
		m := Match{MatchID: id, MapName: "Map", MapAssetID: fmt.Sprintf("asset%d", i%3), MapModule: "mod",
			ImportedAt: base.Add(time.Duration(i%7) * time.Hour).Format(time.RFC3339), Players: []Player{{Name: "p", TeamID: i % 2}}}
		if err := r.SaveMatchMeta(id, m); err != nil {
			t.Fatal(err)
		}
		if i%2 == 0 {
			stats := fmt.Sprintf(`{"MatchInfo":{"MapVariant":{"AssetId":%q,"VersionId":"v%d"}}}`, m.MapAssetID, i)
			if err := r.WriteFile(filepath.Join(r.MatchesDir(), id, "stats-full.json"), []byte(stats)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := os.MkdirAll(filepath.Join(r.MatchesDir(), "aaaaaaaa", "chunks"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := r.WriteFile(filepath.Join(r.MatchesDir(), "bbbbbbbb", "match.json"), []byte("{not json")); err != nil {
		t.Fatal(err)
	}
	return r
}

// reopen is a new Root over the same folders: a new process, nothing in memory.
func reopen(t *testing.T, r *Root) *Root {
	t.Helper()
	o, err := Open(r.Dir(), r.MatchesDir())
	if err != nil {
		t.Fatal(err)
	}
	return o
}

// TestMatchIndexListEqualsFolders — the index lists exactly what the folders say, from a fresh
// process and from the writing one, and a fresh process reads no match.json to do it.
func TestMatchIndexListEqualsFolders(t *testing.T) {
	r := fixtureStore(t, 20)
	want := listFromFolders(t, r)
	got, err := r.ListMatches()
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("writer's list differs: %v\n got %+v\nwant %+v", err, got, want)
	}
	fresh := reopen(t, r)
	got, err = fresh.ListMatches()
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("fresh list differs: %v", err)
	}
	// Proof the fresh listing came from the index: a summary changed behind the index's back
	// (folder time put back) is not seen.
	id := want[0].MatchID
	folder := filepath.Join(r.MatchesDir(), id)
	info, _ := os.Stat(folder)
	if err := os.WriteFile(filepath.Join(folder, "match.json"), []byte(`{"matchId":"`+id+`","mapName":"Changed"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	_ = os.Chtimes(folder, info.ModTime(), info.ModTime())
	if got, _ := reopen(t, r).ListMatches(); got[0].MapName == "Changed" {
		t.Fatal("listing read match.json instead of the index")
	}
}

// TestMatchIndexRebuildsWhenMissingOrOld — a missing, unreadable or older-version index is
// rebuilt from the folders.
func TestMatchIndexRebuildsWhenMissingOrOld(t *testing.T) {
	r := fixtureStore(t, 5)
	want := listFromFolders(t, r)
	for name, content := range map[string]string{
		"missing":    "",
		"unreadable": "{oops",
		"old":        `{"version":0,"rows":[]}`,
	} {
		if content == "" {
			_ = os.Remove(r.indexPath())
		} else if err := os.WriteFile(r.indexPath(), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
		got, err := reopen(t, r).ListMatches()
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("%s index: %v, %d of %d matches", name, err, len(got), len(want))
		}
		if rows, ok := readIndexFile(r.indexPath()); !ok || len(rows) != 7 { // 5 matches, 2 unlisted folders
			t.Fatalf("%s index not rewritten: ok=%v rows=%d", name, ok, len(rows))
		}
	}
}

// TestMatchIndexRepairsDisagreement — a folder with no row is added and a row with no folder is
// dropped, from one listing of the store.
func TestMatchIndexRepairsDisagreement(t *testing.T) {
	r := fixtureStore(t, 4)
	if _, err := r.ListMatches(); err != nil {
		t.Fatal(err)
	}
	// A match copied in by hand (no row) and one removed by hand (row, no folder).
	other := fixtureStore(t, 6)
	added := "00000006-0000-0000-0000-000000000000"
	if err := os.CopyFS(filepath.Join(r.MatchesDir(), added), os.DirFS(filepath.Join(other.MatchesDir(), added))); err != nil {
		t.Fatal(err)
	}
	removed := "00000001-0000-0000-0000-000000000000"
	if err := os.RemoveAll(filepath.Join(r.MatchesDir(), removed)); err != nil {
		t.Fatal(err)
	}
	got, err := r.ListMatches()
	if err != nil || !reflect.DeepEqual(got, listFromFolders(t, r)) {
		t.Fatalf("repaired list differs: %v", err)
	}
	rows, _ := readIndexFile(r.indexPath())
	if _, ok := rows[added]; !ok {
		t.Fatal("copied-in folder has no row")
	}
	if _, ok := rows[removed]; ok {
		t.Fatal("removed folder kept its row")
	}
}

// TestMatchIndexWritePathsUpdateRow — SaveMatchMeta (the last step of every fetch, import and
// rebuild) updates the row, also when another process (another Root) did the write.
func TestMatchIndexWritePathsUpdateRow(t *testing.T) {
	r := fixtureStore(t, 3)
	if _, err := r.ListMatches(); err != nil {
		t.Fatal(err)
	}
	id := "00000002-0000-0000-0000-000000000000"
	child := reopen(t, r) // the decode child's own Root
	m, err := child.MatchMeta(id)
	if err != nil {
		t.Fatal(err)
	}
	m.MapName = "Rebuilt"
	if err := child.SaveMatchMeta(id, m); err != nil {
		t.Fatal(err)
	}
	newID := "00000009-0000-0000-0000-000000000000"
	if err := child.SaveMatchMeta(newID, Match{MatchID: newID, MapName: "New", ImportedAt: "2027-01-01T00:00:00Z"}); err != nil {
		t.Fatal(err)
	}
	got, err := r.ListMatches()
	if err != nil {
		t.Fatal(err)
	}
	if got[0].MatchID != newID {
		t.Fatalf("new match not first: %+v", got[0])
	}
	found := false
	for _, g := range got {
		if g.MatchID == id {
			found = g.MapName == "Rebuilt"
		}
	}
	if !found {
		t.Fatal("rebuilt summary not in the server's list")
	}
	rows, _ := readIndexFile(r.indexPath())
	if rows[newID].Bytes == 0 || !rows[newID].Listed {
		t.Fatalf("new row: %+v", rows[newID])
	}
}

// TestMatchIndexLargeRepairReportsProgress — a store with no index and more folders than the
// inline limit: ListMatchesNow starts the rebuild in the background and reports done of total,
// and the list arrives once it ends.
func TestMatchIndexLargeRepairReportsProgress(t *testing.T) {
	r := fixtureStore(t, indexInlineRepair+10)
	_ = os.Remove(r.indexPath())
	fresh := reopen(t, r)
	ms, prog, err := fresh.ListMatchesNow()
	if err != nil {
		t.Fatal(err)
	}
	if ms != nil || prog.Total != indexInlineRepair+12 {
		t.Fatalf("first answer: %d matches, progress %+v", len(ms), prog)
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		ms, prog, err = fresh.ListMatchesNow()
		if err != nil {
			t.Fatal(err)
		}
		if ms != nil {
			break
		}
		if prog.Done > prog.Total || time.Now().After(deadline) {
			t.Fatalf("progress %+v", prog)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !reflect.DeepEqual(ms, listFromFolders(t, r)) {
		t.Fatal("list after the background rebuild differs")
	}
}

// TestMatchIndexMissingStore — a match store folder that does not exist lists nothing and is
// not created by the listing.
func TestMatchIndexMissingStore(t *testing.T) {
	r, err := Open(t.TempDir(), filepath.Join(t.TempDir(), "gone"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(r.MatchesDir()); err != nil {
		t.Fatal(err)
	}
	if ms, err := r.ListMatches(); err != nil || len(ms) != 0 {
		t.Fatalf("%v %v", ms, err)
	}
	if _, err := os.Stat(r.MatchesDir()); !os.IsNotExist(err) {
		t.Fatal("listing created the match store")
	}
}

// TestMatchMetaNotBehindIndexLocks — one match's own reads (MatchMeta, its paths) answer while
// the index lock and the repair lock are held, as by a long repair: the find for one id
// (serve_find.go findNamedMatches) reads through them alone.
func TestMatchMetaNotBehindIndexLocks(t *testing.T) {
	r, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := r.SaveMatchMeta("a0a1", Match{MatchID: "a0a1", MapName: "Live Fire"}); err != nil {
		t.Fatal(err)
	}
	r.idx.repair.Lock()
	r.idx.mu.Lock()
	defer r.idx.repair.Unlock()
	defer r.idx.mu.Unlock()
	done := make(chan error, 1)
	go func() {
		m, err := r.MatchMeta("a0a1")
		if err == nil && m.MapName != "Live Fire" {
			err = fmt.Errorf("map %q", m.MapName)
		}
		if err == nil {
			_, err = r.MatchReplayPath("a0a1")
		}
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(30 * time.Second): // a bound on a hang, not a wait the answer needs
		t.Fatal("MatchMeta waited on the index locks")
	}
}
