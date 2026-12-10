// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package ekurport

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestWriteExportRefusesNonEmptyDir checks that WriteExport refuses a target dir that is
// not empty, before it touches the game.
func TestWriteExportRefusesNonEmptyDir(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "junk.txt"), []byte("x"), 0o644); err != nil {
		t.Fatalf("seed dir: %v", err)
	}
	if _, err := WriteExport(context.Background(), "", dir); err == nil {
		t.Fatal("expected WriteExport to refuse a non-empty dir")
	}
}

// A job that panics fails the export with an error instead of ending the process.
func TestRunWriterPoolPanicBecomesError(t *testing.T) {
	jobs := []writeJob{{part: 0, files: func() ([]exportFile, error) {
		var s []int
		_ = s[0]
		return nil, nil
	}}}
	_, _, err := runWriterPool(context.Background(), t.TempDir(), jobs, 2)
	if err == nil || !strings.Contains(err.Error(), "panic") {
		t.Fatalf("runWriterPool did not report the panic as an error: %v", err)
	}
}
