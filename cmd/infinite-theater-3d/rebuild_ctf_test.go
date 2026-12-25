// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// Set IT3D_CTF_TEST_MATCH to a stored two-flag game where both flags move.
// Rebuild only a temporary copy of the source records, never the player's cache.
func TestStoredTwoFlagCarries(t *testing.T) {
	src := os.Getenv("IT3D_CTF_TEST_MATCH")
	if src == "" {
		t.Skip("IT3D_CTF_TEST_MATCH not set")
	}
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	id := filepath.Base(src)
	for _, name := range []string{"match.json", "stats.json", "manifest.json", "map.mvar"} {
		raw, err := os.ReadFile(filepath.Join(src, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := root.WriteFile(variantPath(root, id, name), raw); err != nil {
			t.Fatal(err)
		}
	}
	dst, err := root.MatchChunksDir(id)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.CopyFS(dst, os.DirFS(filepath.Join(src, "chunks"))); err != nil {
		t.Fatal(err)
	}
	raw, err := buildStoredJSON(root, id, importFlags{rebuild: true})
	if err != nil {
		t.Fatal(err)
	}
	var result struct {
		Coverage struct {
			FlagCarries struct{ Spawns, Carries, CarrierTeamUnknown, Overlaps int }
		}
		FlagCarries []struct {
			Team  int
			Spans []struct {
				State string
			}
		}
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatal(err)
	}
	got := result.Coverage.FlagCarries
	counts := map[int]int{}
	for _, flag := range result.FlagCarries {
		for _, s := range flag.Spans {
			if s.State == "carried" {
				counts[flag.Team]++
			}
		}
	}
	if got.Spawns < 2 || got.CarrierTeamUnknown != 0 || counts[0] == 0 || counts[1] == 0 || len(counts) != 2 || counts[0]+counts[1] != got.Carries {
		t.Fatalf("expected two team flags with all carries accounted for, got %+v, by team %v", got, counts)
	}
	t.Logf("two flag coverage %+v, by team %v", got, counts)
}
