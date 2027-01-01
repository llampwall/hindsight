// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package store

// move_safety_test.go — the mover never loses a match: a destination that is the current
// store under another name, a copy whose bytes differ from the original, an existing copy
// with different content, and a destination that is a drive root (review of
// feat/match-store-ui, 2026-12-04: the first three deleted the only copy before these fixes).

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// wholeIn says whether every match of ids is in dir with its original chunk (1000*(i+1) x's).
func wholeIn(t *testing.T, dir string, ids []string) bool {
	t.Helper()
	for i, id := range ids {
		b, err := os.ReadFile(filepath.Join(dir, id, "chunks", "chunk_00.bin"))
		if err != nil || !bytes.Equal(b, bytes.Repeat([]byte("x"), 1000*(i+1))) {
			return false
		}
	}
	return true
}

// TestMoveVerifiesCopiedContent — a copy whose bytes differ from the original (the same size)
// fails the move; the original stays whole and nothing is left in the new store.
func TestMoveVerifiesCopiedContent(t *testing.T) {
	from, ids := storeWith(t, 2)
	to := emptyDir(t)
	corruptCopies(t)
	_, err := MoveMatches(context.Background(), from, to, nil)
	if err == nil {
		t.Fatal("a copy with different bytes was accepted")
	}
	if !wholeIn(t, from, ids) {
		t.Fatal("an original was removed or changed after a bad copy")
	}
	if got := folders(t, to); len(got) != 0 {
		t.Fatalf("bad copies left in the new store: %v", got)
	}
}

// TestMoveKeepsDifferentContentAtDestination — the new store already holds a match with the
// same file names and sizes but different bytes: both are kept and the match is listed.
func TestMoveKeepsDifferentContentAtDestination(t *testing.T) {
	from, ids := storeWith(t, 1)
	to := emptyDir(t)
	dst := filepath.Join(to, ids[0])
	if err := os.CopyFS(dst, os.DirFS(filepath.Join(from, ids[0]))); err != nil {
		t.Fatal(err)
	}
	zeros := bytes.Repeat([]byte{0}, 1000)
	if err := os.WriteFile(filepath.Join(dst, "chunks", "chunk_00.bin"), zeros, 0o644); err != nil {
		t.Fatal(err)
	}
	p, err := MoveMatches(context.Background(), from, to, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !wholeIn(t, from, ids) {
		t.Fatal("the original was removed although the copy in the new store differs")
	}
	if b, _ := os.ReadFile(filepath.Join(dst, "chunks", "chunk_00.bin")); !bytes.Equal(b, zeros) {
		t.Fatal("the existing copy in the new store was changed")
	}
	if len(p.Kept) != 1 {
		t.Fatalf("kept = %v, want the match listed", p.Kept)
	}
}

// TestMoveRefusesDriveRoot — a drive root is never a store: refused before anything is read
// (the context is already cancelled, so a mover without the check stops harmlessly).
func TestMoveRefusesDriveRoot(t *testing.T) {
	from, _ := storeWith(t, 1)
	root := filepath.VolumeName(from) + string(filepath.Separator)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := MoveMatches(ctx, from, root, nil)
	if err == nil || errors.Is(err, ErrMoveCancelled) || !strings.Contains(err.Error(), "root of a drive") {
		t.Fatalf("drive root %s: err = %v, want the drive-root refusal", root, err)
	}
}

// TestDestinationProblem — the panel refuses a drive root, the app's data folder and anything
// in it but the default store, and a folder inside a code repository; the default store
// folder (inside the data folder, itself possibly inside a repository) and a plain folder
// elsewhere are fine.
func TestDestinationProblem(t *testing.T) {
	base := t.TempDir()
	repo := filepath.Join(base, "repo")
	data := filepath.Join(repo, "data")
	for _, d := range []string{filepath.Join(repo, ".git"), filepath.Join(data, "matches"), filepath.Join(data, "variant-cache", "shared"), filepath.Join(repo, "web"), filepath.Join(base, "elsewhere")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	cases := map[string]string{
		filepath.VolumeName(base) + `\`: "root of a drive",
		data:                            "data folder",
		filepath.Join(data, "variant-cache", "shared"): "data folder",
		repo:                             "data folder",
		filepath.Join(repo, "web"):       "code repository",
		filepath.Join(data, "matches"):   "",
		filepath.Join(base, "elsewhere"): "",
	}
	for dir, want := range cases {
		got := DestinationProblem(dir, data)
		if (want == "") != (got == "") || !strings.Contains(got, want) {
			t.Errorf("%s: %q, want %q", dir, got, want)
		}
	}
}

// TestMoveReportsCheckPhase — the check reads back every byte, and the progress says so.
func TestMoveReportsCheckPhase(t *testing.T) {
	from, _ := storeWith(t, 2)
	to := emptyDir(t)
	sawChecking := false
	p, err := MoveMatches(context.Background(), from, to, func(m MoveProgress) {
		if m.Phase == "checking" {
			sawChecking = true
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	if !sawChecking || p.BytesVerified != p.BytesTotal {
		t.Fatalf("checking seen %v, verified %d of %d", sawChecking, p.BytesVerified, p.BytesTotal)
	}
}

// TestMoveClosesCopiesBeforeRemoval — when the move returns, no handle is open on a copy (on
// Windows a folder with an open file cannot be renamed) and the originals are out of the old
// store's listing.
func TestMoveClosesCopiesBeforeRemoval(t *testing.T) {
	from, ids := storeWith(t, 2)
	to := emptyDir(t)
	if _, err := MoveMatches(context.Background(), from, to, nil); err != nil {
		t.Fatal(err)
	}
	for _, id := range ids {
		if err := os.Rename(filepath.Join(to, id), filepath.Join(to, id+"-renamed")); err != nil {
			t.Fatalf("a copy of %s is still held open: %v", id, err)
		}
	}
	if len(folders(t, from)) != 0 {
		t.Fatal("originals left in the old store")
	}
}

// TestMoveKeepsOriginalsAside — a move deletes no original: each moved match, and one already
// in the new store with the same bytes, is whole in from\.moved, the old store lists none of
// them, and the progress counts them with their bytes.
func TestMoveKeepsOriginalsAside(t *testing.T) {
	from, ids := storeWith(t, 3)
	to := emptyDir(t)
	if err := os.CopyFS(filepath.Join(to, ids[0]), os.DirFS(filepath.Join(from, ids[0]))); err != nil {
		t.Fatal(err)
	}
	p, err := MoveMatches(context.Background(), from, to, nil)
	if err != nil {
		t.Fatal(err)
	}
	held := filepath.Join(from, HeldDirName)
	if !wholeIn(t, held, ids) || !wholeIn(t, to, ids) {
		t.Fatal("an original or a copy is not whole")
	}
	if len(folders(t, from)) != 0 {
		t.Fatalf("the old store still lists %v", folders(t, from))
	}
	if p.HeldMatches != 3 || p.HeldBytes != p.BytesTotal {
		t.Fatalf("held %d matches, %d bytes of %d", p.HeldMatches, p.HeldBytes, p.BytesTotal)
	}
	if n, b, err := HeldOriginals(from); err != nil || n != 3 || b != p.BytesTotal {
		t.Fatalf("HeldOriginals = %d, %d, %v", n, b, err)
	}
	// The match index ignores the holding folder.
	r, err := Open(t.TempDir(), from)
	if err != nil {
		t.Fatal(err)
	}
	if l, err := r.listStore(); err != nil || len(l.dirs) != 0 {
		t.Fatalf("the old store's index lists %v (%v)", l.dirs, err)
	}
}

// TestMoveSetAsideNameTaken — an id an earlier move already holds gets a numbered name.
func TestMoveSetAsideNameTaken(t *testing.T) {
	from, ids := storeWith(t, 1)
	to := emptyDir(t)
	if err := os.MkdirAll(filepath.Join(from, HeldDirName, ids[0]), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := MoveMatches(context.Background(), from, to, nil); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(from, HeldDirName, ids[0]+".2", "chunks", "chunk_00.bin")); err != nil || len(b) != 1000 {
		t.Fatalf("the original was not set aside under a numbered name: %v", err)
	}
}

// TestRemoveHeldOriginals — removing the held originals removes only the holding folder's
// match folders, then the folder; a link inside it is left and named, and nothing else in the
// old store is touched.
func TestRemoveHeldOriginals(t *testing.T) {
	from, ids := storeWith(t, 2)
	to := emptyDir(t)
	if _, err := MoveMatches(context.Background(), from, to, nil); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(from, "keep.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "outside")
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "precious"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(from, HeldDirName, "linked")
	linked := os.Symlink(outside, link) == nil
	r, err := RemoveHeldOriginals(from)
	if err != nil {
		t.Fatal(err)
	}
	if r.Removed != 2 || r.Bytes != int64(3000+2*(len(`{"matchId":"aaaaaaaa"}`)+2)) {
		t.Fatalf("removal %+v", r)
	}
	if _, err := os.Stat(filepath.Join(outside, "precious")); err != nil {
		t.Fatal("a file outside the holding folder was removed through a link")
	}
	if _, err := os.Stat(filepath.Join(from, "keep.txt")); err != nil {
		t.Fatal("a file of the old store outside the holding folder was removed")
	}
	if !wholeIn(t, to, ids) {
		t.Fatal("the new store lost a match")
	}
	if linked {
		if len(r.Left) != 1 || !strings.Contains(r.Left[0], "linked") {
			t.Fatalf("the link was not named as left: %+v", r)
		}
		if _, err := os.Lstat(link); err != nil {
			t.Fatal("the link was removed")
		}
	} else if _, err := os.Stat(filepath.Join(from, HeldDirName)); !os.IsNotExist(err) {
		t.Fatalf("the empty holding folder is still there: %v", err)
	}
	if n, _, _ := HeldOriginals(from); n != 0 && !linked {
		t.Fatalf("%d originals still held", n)
	}
}

// TestHeldRecordRoundTrip — the record survives being written and read, and clears.
func TestHeldRecordRoundTrip(t *testing.T) {
	data := t.TempDir()
	if _, ok := ReadHeldRecord(data); ok {
		t.Fatal("a record with none written")
	}
	want := HeldRecord{Dir: `D:\old`, Matches: 2, Bytes: 42}
	if err := WriteHeldRecord(data, want); err != nil {
		t.Fatal(err)
	}
	if got, ok := ReadHeldRecord(data); !ok || got != want {
		t.Fatalf("read %+v %v", got, ok)
	}
	if err := ClearHeldRecord(data); err != nil {
		t.Fatal(err)
	}
	if _, ok := ReadHeldRecord(data); ok {
		t.Fatal("the record outlived its clear")
	}
}
