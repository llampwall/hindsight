// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package theater_test

// storage_test.go - the façade's measure and removal of what the host's data folder holds, over a
// temporary folder of fake files and, for a registered match, the minifilm of the contract tests.
// No game: nothing is built.

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/theater"
)

// openAt opens a host over dir with no game and closes it with the test.
func openAt(t *testing.T, dir string) (*theater.Host, *fakeHalo) {
	t.Helper()
	halo := &fakeHalo{}
	h, err := theater.Open(theater.Config{
		DataDir:     dir,
		HTTPClient:  &http.Client{Transport: halo},
		Credentials: func(context.Context) (theater.Credentials, error) { return theater.Credentials{Spartan: "tok", Clearance: "clr"}, nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { h.Close(time.Second) })
	return h, halo
}

func writeFake(t *testing.T, path string, n int) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, make([]byte, n), 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestStorageUsageAndRemoveMap: the space is told apart by kind, a map's files go with RemoveMap,
// a file outside the folder is never touched.
func TestStorageUsageAndRemoveMap(t *testing.T) {
	dir := t.TempDir()
	outside := filepath.Join(t.TempDir(), "keep.bin")
	writeFake(t, outside, 5)
	writeFake(t, filepath.Join(dir, "maps", "moda.glb"), 100)
	writeFake(t, filepath.Join(dir, "maps", "moda.high.glb"), 200)
	writeFake(t, filepath.Join(dir, "maps", "modb.glb"), 50)
	writeFake(t, filepath.Join(dir, "weapons", "index.json"), 70)
	writeFake(t, filepath.Join(dir, "gamecms", "x.json"), 7)
	h, _ := openAt(t, dir)

	u, err := h.Usage()
	if err != nil {
		t.Fatal(err)
	}
	if u.Libraries != 70 || u.Other < 7 {
		t.Errorf("Usage = libraries %d other %d, want 70 and at least 7", u.Libraries, u.Other)
	}
	if len(u.Maps) != 2 || u.Maps[0].MapKey != "moda" || u.Maps[0].Bytes != 300 || u.Maps[0].MapBytes != 300 || u.Maps[1].Bytes != 50 {
		t.Fatalf("Maps = %+v, want moda 300 and modb 50", u.Maps)
	}

	freed, err := h.RemoveMap("moda")
	if err != nil {
		t.Fatal(err)
	}
	if freed != 300 {
		t.Errorf("freed = %d, want 300 (the map's files)", freed)
	}
	if _, err := os.Stat(filepath.Join(dir, "maps", "moda.glb")); err == nil {
		t.Error("the map file is still there")
	}
	if _, err := os.Stat(filepath.Join(dir, "maps", "modb.glb")); err != nil {
		t.Error("another map was touched")
	}
	if _, err := os.Stat(outside); err != nil {
		t.Error("a file outside the data folder was touched")
	}
	if _, err := h.RemoveMap("../x"); err == nil {
		t.Error("RemoveMap accepted a path")
	}
}

// TestStorageRegisteredMatch: a registered match is listed under its map, RemoveMatch frees its
// folder and the match reads absent, and RemoveMap of its map keeps it registered.
func TestStorageRegisteredMatch(t *testing.T) {
	h, _ := open(t, nil)
	if err := h.Register(context.Background(), theater.Match{ID: contractMatchID, MapName: "Aquarius", ModeName: "Slayer", Chunk0: miniChunk0(t)}); err != nil {
		t.Fatal(err)
	}
	u, err := h.Usage()
	if err != nil {
		t.Fatal(err)
	}
	if len(u.Maps) != 1 || len(u.Maps[0].MatchIDs) != 1 || u.Maps[0].MatchIDs[0] != contractMatchID || u.Maps[0].Bytes == 0 {
		t.Fatalf("Maps = %+v, want one map holding the registered match", u.Maps)
	}
	key := u.Maps[0].MapKey

	if freed, err := h.RemoveMap(key); err != nil || freed != 0 {
		t.Errorf("RemoveMap of a map with nothing built = %d, %v, want 0 and no error", freed, err)
	}
	if u, _ = h.Usage(); len(u.Maps) != 1 {
		t.Fatalf("RemoveMap unregistered the match: %+v", u.Maps)
	}

	freed, err := h.RemoveMatch(contractMatchID)
	if err != nil {
		t.Fatal(err)
	}
	if freed != u.Maps[0].Bytes {
		t.Errorf("freed = %d, want the match's %d bytes", freed, u.Maps[0].Bytes)
	}
	if st := h.Status(contractMatchID, theater.QualityStandard); st.State != theater.StateAbsent {
		t.Errorf("Status after RemoveMatch = %+v, want absent", st)
	}
	if u, _ = h.Usage(); len(u.Maps) != 0 {
		t.Errorf("Maps after RemoveMatch = %+v, want none", u.Maps)
	}
}

// TestStorageErrBuilding: ErrBuilding is the error callers compare against.
func TestStorageErrBuilding(t *testing.T) {
	if errors.Is(errors.New("x"), theater.ErrBuilding) || theater.ErrBuilding.Error() == "" {
		t.Error("ErrBuilding is not a usable error")
	}
}
