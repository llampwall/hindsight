// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package librev

import (
	"os"
	"path/filepath"
	"testing"
)

func write(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestDirReadsOwnRevisionThenTheEqualOldFolder — a revision's own folder once its index is there;
// before that the old folder at exactly that number, never a lower or a higher one.
func TestDirReadsOwnRevisionThenTheEqualOldFolder(t *testing.T) {
	data := t.TempDir()
	old, own := filepath.Join(data, "weapons"), filepath.Join(data, "weapons", "r143")
	if got := BuildDir(data, "weapons", 143); got != own {
		t.Fatalf("BuildDir %s, want %s", got, own)
	}
	if got := Dir(data, "weapons", 143); got != own {
		t.Fatalf("nothing built: %s, want %s", got, own)
	}
	for body, want := range map[string]string{
		`{"schema":143}`: old, `{"schema":142}`: own, `{"schema":145}`: own, `{}`: own, `broken`: own, `{"schema":143,"a":1}`: old,
	} {
		write(t, filepath.Join(old, IndexFile), body)
		if got := Dir(data, "weapons", 143); got != want {
			t.Errorf("old index %s: %s, want %s", body, got, want)
		}
	}
	write(t, filepath.Join(old, IndexFile), `{"schema":143}`)
	write(t, filepath.Join(own, "part.glb"), "x")
	if got := Dir(data, "weapons", 143); got != old {
		t.Fatalf("own folder without its index: %s, want the old folder", got)
	}
	write(t, filepath.Join(own, IndexFile), `{"schema":143}`)
	if got := Dir(data, "weapons", 143); got != own {
		t.Fatalf("own folder built: %s, want %s", got, own)
	}
	if got := Dir(data, "weapons", 145); got != filepath.Join(data, "weapons", "r145") {
		t.Fatalf("another revision reads %s", got)
	}
}

// TestFileLooksInTheOwnFolderFirst — a file added to the revision's folder is found while the rest
// of the library is still the old folder's.
func TestFileLooksInTheOwnFolderFirst(t *testing.T) {
	data := t.TempDir()
	old, own := filepath.Join(data, "first-person"), BuildDir(data, "first-person", 21)
	write(t, filepath.Join(old, IndexFile), `{"schema":21}`)
	write(t, filepath.Join(old, "a.glb"), "a")
	write(t, filepath.Join(own, "b.glb"), "b")
	if got := File(data, "first-person", 21, "a.glb"); got != filepath.Join(old, "a.glb") {
		t.Errorf("a.glb from %s", got)
	}
	if got := File(data, "first-person", 21, "b.glb"); got != filepath.Join(own, "b.glb") {
		t.Errorf("b.glb from %s", got)
	}
}
