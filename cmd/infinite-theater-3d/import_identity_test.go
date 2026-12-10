// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// TestMatchOfIdentityIsTheSummaryHeader: the summary header holds the id and the four fields
// chunk_00 gives, and nothing the decode adds later.
func TestMatchOfIdentityIsTheSummaryHeader(t *testing.T) {
	got := matchOfIdentity("m1", build.Chunk0Identity{MapName: "Aquarius", MapAssetID: "asset", MapModule: "ctf_aquarius", Build: "HI_1_13_0"})
	want := store.Match{MatchID: "m1", MapName: "Aquarius", MapAssetID: "asset", MapModule: "ctf_aquarius", Build: "HI_1_13_0"}
	if got.MatchID != want.MatchID || got.MapName != want.MapName || got.MapAssetID != want.MapAssetID ||
		got.MapModule != want.MapModule || got.Build != want.Build {
		t.Fatalf("header = %+v, want %+v", got, want)
	}
	if got.DurationMS != 0 || len(got.Players) != 0 || got.ImportedAt != "" {
		t.Fatalf("the header carries what only the decode knows: %+v", got)
	}
}

// TestStoredDecodeInputStartsFromTheMapIdentity: the decode's input is the map identity input
// (name and catalog overrides, stored map link) plus the stored match's files.
func TestStoredDecodeInputStartsFromTheMapIdentity(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	const id = "abc"
	pair := filepath.Join(root.MatchesDir(), id, "map-mode-pair.json")
	if err = os.MkdirAll(filepath.Dir(pair), 0o755); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(pair, []byte(`{"MapLink":{"AssetId":"asset","PublicName":"Streets - Ranked"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	ident := mapIdentityInput(root, id, "Streets", "catalog.json")
	if ident.MapName != "Streets" || ident.CatalogPath != "catalog.json" || ident.MatchMap != (build.MapLink{AssetID: "asset", Name: "Streets - Ranked"}) {
		t.Fatalf("identity input = %+v", ident)
	}
	if ident.ChunkDir != "" || ident.MatchID != "" || ident.ManifestPath != "" {
		t.Fatalf("the identity input names no film file: %+v", ident)
	}
	in := storedDecodeInput(root, id, importFlags{mapName: "Streets", catalog: "catalog.json"})
	chunkDir, _ := root.MatchChunksDir(id)
	if in.ChunkDir != chunkDir || in.MatchID != id || in.MapName != "Streets" || in.CatalogPath != "catalog.json" || in.MatchMap != ident.MatchMap {
		t.Fatalf("decode input = %+v", in)
	}
}
