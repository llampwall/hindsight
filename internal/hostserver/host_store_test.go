// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package hostserver

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/buildlock"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

const (
	storeMatchA = "00000000-0000-4000-8000-0000000000a1"
	storeMatchB = "00000000-0000-4000-8000-0000000000b2"
	storeMatchC = "00000000-0000-4000-8000-0000000000c3"
)

// storeHost is a host over a fresh data folder, with no runner.
func storeHost(t *testing.T) (*Host, *store.Root) {
	t.Helper()
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return &Host{h: serverHandlers{root: root}}, root
}

func writeBytes(t *testing.T, path string, n int) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, make([]byte, n), 0o644); err != nil {
		t.Fatal(err)
	}
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// register stores a match of module with its map variant file (what a layer is keyed by when the
// stats name no published version) and, for each quality, a layer in the shared cache.
func register(t *testing.T, root *store.Root, id, module string, mvar string) {
	t.Helper()
	if err := root.SaveMatchMeta(id, store.Match{MatchID: id, MapName: module, MapModule: module}); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(variantPath(root, id, "map.mvar"), []byte(mvar)); err != nil {
		t.Fatal(err)
	}
}

func sharedOf(root *store.Root, id string, q meshjobs.Quality) string { return variantSharedGLB(root, id, q) }

// A data folder's room is told apart by kind, a file counting once.
func TestUsageTellsKindsApart(t *testing.T) {
	x, root := storeHost(t)
	dir := root.Dir()
	writeBytes(t, filepath.Join(dir, "maps", "moda.glb"), 100)
	writeBytes(t, filepath.Join(dir, "maps", "moda.high.glb"), 200)
	writeBytes(t, filepath.Join(dir, "maps", "moda.bvh"), 10)
	writeBytes(t, filepath.Join(dir, "maps", "modb.glb"), 50)
	writeBytes(t, filepath.Join(dir, "weapons", "index.json"), 70)
	writeBytes(t, filepath.Join(dir, "weapons"+staleSuffix, "index.json"), 5)
	writeBytes(t, filepath.Join(dir, "gamecms", "x.json"), 7)
	writeBytes(t, filepath.Join(dir, "matches", storeMatchC, "stats.json"), 3) // not registered
	register(t, root, storeMatchA, "moda", "mvar-a")
	writeBytes(t, filepath.Join(dir, "matches", storeMatchA, "variant.glb"), 20) // legacy copy
	writeBytes(t, sharedOf(root, storeMatchA, meshjobs.QualityStandard), 400)
	writeBytes(t, sharedOf(root, storeMatchA, meshjobs.QualityHigh), 800)
	writeBytes(t, filepath.Join(dir, "variant-cache", "shared", "orphan.glb"), 9)

	u, err := x.Usage()
	if err != nil {
		t.Fatal(err)
	}
	if u.Libraries != 75 {
		t.Errorf("libraries %d, want 75", u.Libraries)
	}
	matchFolderA := treeSize(filepath.Join(dir, "matches", storeMatchA))
	// Other: the gamecms file, the unregistered match's folder, the orphan layer and the match
	// index the store keeps beside the match folders.
	var index int64
	if info, err := os.Stat(filepath.Join(root.MatchesDir(), store.IndexFileName)); err == nil {
		index = info.Size()
	}
	if u.Other != 7+3+9+index {
		t.Errorf("other = %d, want %d (19 and the %d-byte match index)", u.Other, 19+index, index)
	}
	if len(u.Maps) != 2 || u.Maps[0].MapKey != "moda" || u.Maps[1].MapKey != "modb" {
		t.Fatalf("maps = %+v, want moda and modb", u.Maps)
	}
	a := u.Maps[0]
	if a.MapBytes != 310 || a.LayerBytes != 20+400+800 || a.Bytes != 310+matchFolderA+1200 {
		t.Errorf("moda = %+v, want map 310, layers 1220, total %d", a, 310+matchFolderA+1200)
	}
	if len(a.MatchIDs) != 1 || a.MatchIDs[0] != storeMatchA || u.Maps[1].Bytes != 50 {
		t.Errorf("moda matches %v, modb %+v", a.MatchIDs, u.Maps[1])
	}
}

// RemoveMap deletes a map's files and its matches' layers, keeps the matches registered and the
// other maps, and touches nothing outside the data folder.
func TestRemoveMapKeepsTheMatches(t *testing.T) {
	x, root := storeHost(t)
	dir := root.Dir()
	outside := filepath.Join(t.TempDir(), "keep.bin")
	writeBytes(t, outside, 5)
	writeBytes(t, filepath.Join(dir, "maps", "moda.glb"), 100)
	writeBytes(t, filepath.Join(dir, "maps", "moda.high.bvh"), 10)
	writeBytes(t, filepath.Join(dir, "maps", "modb.glb"), 50)
	register(t, root, storeMatchA, "moda", "mvar-a")
	register(t, root, storeMatchB, "modb", "mvar-b")
	writeBytes(t, filepath.Join(dir, "matches", storeMatchA, "variant.high.glb"), 20)
	sharedA := sharedOf(root, storeMatchA, meshjobs.QualityStandard)
	sharedB := sharedOf(root, storeMatchB, meshjobs.QualityStandard)
	writeBytes(t, sharedA, 400)
	writeBytes(t, sharedB, 300)

	freed, err := x.RemoveMap("moda")
	if err != nil {
		t.Fatal(err)
	}
	if freed != 100+10+20+400 {
		t.Errorf("freed = %d, want 530", freed)
	}
	for _, gone := range []string{filepath.Join(dir, "maps", "moda.glb"), sharedA, filepath.Join(dir, "matches", storeMatchA, "variant.high.glb")} {
		if exists(gone) {
			t.Errorf("%s is still there", filepath.Base(gone))
		}
	}
	for _, kept := range []string{filepath.Join(dir, "maps", "modb.glb"), sharedB, outside} {
		if !exists(kept) {
			t.Errorf("%s was removed", filepath.Base(kept))
		}
	}
	if _, err := root.MatchMeta(storeMatchA); err != nil {
		t.Errorf("RemoveMap unregistered the match: %v", err)
	}
	if freed, err := x.RemoveMap("moda"); err != nil || freed != 0 {
		t.Errorf("RemoveMap of a map that is gone = %d, %v, want 0 and no error", freed, err)
	}
	if _, err := x.RemoveMap("../x"); err == nil {
		t.Error("RemoveMap accepted a path")
	}
}

// RemoveMatch deletes the match's folder, keeps the map, and keeps a layer file a sibling match
// of the map still reads.
func TestRemoveMatchKeepsWhatASiblingReads(t *testing.T) {
	x, root := storeHost(t)
	dir := root.Dir()
	writeBytes(t, filepath.Join(dir, "maps", "moda.glb"), 100)
	register(t, root, storeMatchA, "moda", "same-variant")
	register(t, root, storeMatchB, "moda", "same-variant") // the same layer as A's
	register(t, root, storeMatchC, "moda", "own-variant")
	shared := sharedOf(root, storeMatchA, meshjobs.QualityStandard)
	if shared != sharedOf(root, storeMatchB, meshjobs.QualityStandard) || shared == sharedOf(root, storeMatchC, meshjobs.QualityStandard) {
		t.Fatal("the test's layers are not shared as intended")
	}
	writeBytes(t, shared, 400)
	own := sharedOf(root, storeMatchC, meshjobs.QualityStandard)
	writeBytes(t, own, 300)

	freedA, err := x.RemoveMatch(storeMatchA)
	if err != nil {
		t.Fatal(err)
	}
	if !exists(shared) {
		t.Error("a layer file the sibling reads was removed")
	}
	if exists(filepath.Join(dir, "matches", storeMatchA)) || !exists(filepath.Join(dir, "maps", "moda.glb")) {
		t.Error("the match folder is still there, or the map went")
	}
	if freedA == 0 {
		t.Error("RemoveMatch freed nothing")
	}
	if _, err := x.RemoveMatch(storeMatchB); err != nil {
		t.Fatal(err)
	}
	if exists(shared) {
		t.Error("the layer stayed when its last match was removed")
	}
	freedC, err := x.RemoveMatch(storeMatchC)
	if err != nil || exists(own) || freedC < 300 {
		t.Errorf("RemoveMatch of the last match: freed %d, %v, own layer present %v", freedC, err, exists(own))
	}
	if freed, err := x.RemoveMatch(storeMatchC); err != nil || freed != 0 {
		t.Errorf("RemoveMatch of a match that is gone = %d, %v, want 0 and no error", freed, err)
	}
	if _, err := x.RemoveMatch("../x"); err == nil {
		t.Error("RemoveMatch accepted a path")
	}
}

// A removal refuses, with nothing removed, while a build that reads the files runs in this
// process, and takes the match's queued builds out of the queue when it goes through.
func TestRemoveRefusedWhileABuildRuns(t *testing.T) {
	x, jobs := queueHost(t)
	root := x.h.root
	writeBytes(t, filepath.Join(root.Dir(), "maps", "moda.glb"), 100)
	// queueHost's running build is "running": it does not read these files, so a removal passes.
	jobs.Enqueue(variantJobKey(queueMatchA, meshjobs.QualityStandard))
	if _, err := x.RemoveMatch(queueMatchA); err != nil {
		t.Fatalf("RemoveMatch beside an unrelated build: %v", err)
	}
	if s := jobs.Snapshot(variantJobKey(queueMatchA, meshjobs.QualityStandard)); s.State != meshjobs.StateAbsent {
		t.Errorf("the removed match's queued layer is %s, want absent", s.State)
	}
	// Now a build of the map B reads runs.
	y, jobs2 := blockedHost(t, "modb", queueMatchB)
	writeBytes(t, filepath.Join(y.h.root.Dir(), "maps", "modb.glb"), 50)
	jobs2.Enqueue("modb")
	waitBuildingModule(t, jobs2, "modb")
	if freed, err := y.RemoveMatch(queueMatchB); !errors.Is(err, ErrBuilding) || freed != 0 {
		t.Fatalf("RemoveMatch while its map builds = %d, %v, want ErrBuilding", freed, err)
	}
	if freed, err := y.RemoveMap("modb"); !errors.Is(err, ErrBuilding) || freed != 0 {
		t.Fatalf("RemoveMap while it builds = %d, %v, want ErrBuilding", freed, err)
	}
	if _, err := y.h.root.MatchMeta(queueMatchB); err != nil {
		t.Errorf("a refused removal unregistered the match: %v", err)
	}
	if !exists(filepath.Join(y.h.root.Dir(), "maps", "modb.glb")) {
		t.Error("a refused removal deleted the map")
	}
}

// A build lock another process holds refuses the removal too.
func TestRemoveRefusedWhileAnotherProcessBuilds(t *testing.T) {
	x, root := storeHost(t)
	register(t, root, storeMatchA, "moda", "mvar-a")
	release, _, err := buildlock.Acquire(context.Background(), buildLocksDir(root), variantJobKey(storeMatchA, meshjobs.QualityHigh))
	if err != nil {
		t.Fatal(err)
	}
	if freed, err := x.RemoveMatch(storeMatchA); !errors.Is(err, ErrBuilding) || freed != 0 {
		t.Fatalf("RemoveMatch with its layer's lock held = %d, %v, want ErrBuilding", freed, err)
	}
	if _, err := root.MatchMeta(storeMatchA); err != nil {
		t.Fatalf("a refused removal unregistered the match: %v", err)
	}
	release()
	if _, err := x.RemoveMatch(storeMatchA); err != nil {
		t.Fatalf("RemoveMatch once the lock is free: %v", err)
	}
	// The removal gave its locks back.
	again, _, err := buildlock.Acquire(context.Background(), buildLocksDir(root), variantJobKey(storeMatchA, meshjobs.QualityHigh))
	if err != nil {
		t.Fatal(err)
	}
	again()
}

// A link inside a match folder refuses the removal and leaves the folder whole.
func TestRemoveMatchRefusesALink(t *testing.T) {
	x, root := storeHost(t)
	register(t, root, storeMatchA, "moda", "mvar-a")
	elsewhere := t.TempDir()
	writeBytes(t, filepath.Join(elsewhere, "precious"), 5)
	link := filepath.Join(root.Dir(), "matches", storeMatchA, "link")
	if os.Symlink(elsewhere, link) != nil && !(runtime.GOOS == "windows" && exec.Command("cmd", "/c", "mklink", "/J", link, elsewhere).Run() == nil) {
		t.Skip("cannot create a link here")
	}
	if _, err := x.RemoveMatch(storeMatchA); err == nil {
		t.Fatal("RemoveMatch went through a folder holding a link")
	}
	if !exists(filepath.Join(elsewhere, "precious")) {
		t.Fatal("the link was followed")
	}
	if _, err := root.MatchMeta(storeMatchA); err != nil {
		t.Fatalf("a refused removal unregistered the match: %v", err)
	}
}
