// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package safefs

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// makeLink links link to target: a symlink, or on Windows without the privilege a directory
// junction. It reports whether a link could be made.
func makeLink(target, link string) bool {
	if os.Symlink(target, link) == nil {
		return true
	}
	return runtime.GOOS == "windows" && exec.Command("cmd", "/c", "mklink", "/J", link, target).Run() == nil
}

// CheckTree changes nothing, accepts a missing path and a plain tree, and refuses a tree that
// holds a link, naming what it checked.
func TestCheckTree(t *testing.T) {
	dir := t.TempDir()
	if err := CheckTree(filepath.Join(dir, "missing"), "folder"); err != nil {
		t.Fatalf("a missing path: %v", err)
	}
	tree := filepath.Join(dir, "tree")
	if err := os.MkdirAll(filepath.Join(tree, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tree, "sub", "f"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := CheckTree(tree, "folder"); err != nil {
		t.Fatalf("a plain tree: %v", err)
	}
	if !makeLink(dir, filepath.Join(tree, "link")) {
		t.Skip("cannot create a link here")
	}
	err := CheckTree(tree, "match folder")
	if err == nil || !strings.Contains(err.Error(), "match folder contains a symlink or junction") {
		t.Fatalf("a tree holding a link: %v", err)
	}
	if err := RemoveTree(tree, "match folder"); err == nil {
		t.Fatal("RemoveTree removed a tree holding a link")
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatalf("the link was followed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(tree, "sub", "f")); err != nil {
		t.Fatalf("a refused removal left the tree changed: %v", err)
	}
}
