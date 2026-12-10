// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package endmatchvoice

import (
	"context"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestBuildFromTheInstalledGame — with Candidates empty (end_defeat_voice_en_01, this package's
// only candidate, now comes from internal/eventsounds by direct id), a build against the
// installed game writes nothing and reports nothing missing: this duration-guess path is kept
// idle, not broken, for a future stem no direct id is found for.
func TestBuildFromTheInstalledGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	dir := t.TempDir()
	res, err := Build(context.Background(), Options{GameRoot: root, OutDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	if res.Files != 0 || len(res.Missing) != 0 || len(res.Manifest.Sounds) != 0 {
		t.Fatalf("files %d missing %v sounds %v, want all empty (Candidates is empty)", res.Files, res.Missing, res.Manifest.Sounds)
	}
}
