// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
	"github.com/llampwall/infinite-theater-3d/internal/store"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestBackfillForgeProbes: a stored Forge match with its map variant but no light probes gets
// them from its map's published files (asset and version from its stored stats), written beside
// its map.mvar; a second call in the same run asks nothing more.
func TestBackfillForgeProbes(t *testing.T) {
	var hits atomic.Int32
	var base string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch r.URL.Path {
		case "/hi/Maps/asset/versions/v1":
			fmt.Fprintf(w, `{"AssetId":"asset","VersionId":"v1","Files":{"Prefix":%q,"FileRelativePaths":["map.mvar","lightprobes.blob","cubemap.blob"]}}`, base+"/blob")
		case "/blob/cubemap.blob":
			fmt.Fprint(w, "cubes")
		case "/blob/map.mvar":
			fmt.Fprint(w, "map")
		case "/blob/lightprobes.blob":
			fmt.Fprint(w, "probes")
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	base = s.URL
	prev := forgeProbesClient
	defer func() { forgeProbesClient = prev }()
	forgeProbesClient = func(context.Context, *store.Root) (*haloapi.Client, error) {
		return haloapi.New(s.Client(), haloapi.Endpoints{Discovery: s.URL + "/hi"}, "fake", "fake"), nil
	}

	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	const id = "5cdb5a55-0000-0000-0000-000000000001"
	if err := root.SaveMatchMeta(id, store.Match{MatchID: id, MapModule: "fo09_academy", MapAssetID: "asset", ImportedAt: "2026-01-01T00:00:00Z"}); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(variantPath(root, id, "stats-full.json"), []byte(`{"MatchInfo":{"MapVariant":{"AssetId":"asset","VersionId":"v1"}}}`)); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(variantPath(root, id, "map.mvar"), []byte("map")); err != nil {
		t.Fatal(err)
	}
	m, err := root.MatchMeta(id)
	if err != nil {
		t.Fatal(err)
	}
	backfillForgeProbesFor(context.Background(), root, meshKeyOf(m))
	got, err := os.ReadFile(variantPath(root, id, himap.FichierSondesForge))
	if err != nil || string(got) != "probes" {
		t.Fatalf("probes %q %v", got, err)
	}
	if got, err := os.ReadFile(variantPath(root, id, haloapi.CubemapsFile)); err != nil || string(got) != "cubes" {
		t.Fatalf("cubes %q %v", got, err)
	}
	if _, ok := forgeMeshMatch(root, meshKeyOf(m)); !ok || !hasMatchForgeProbes(root, id) {
		t.Fatal("backfilled match not picked with its probes")
	}
	n := hits.Load()
	if backfillForgeProbes(context.Background(), root, m) || hits.Load() != n {
		t.Fatal("a match that holds its probes fetched again")
	}
}

// TestBackfillForgeProbesOnce: a failed backfill (no client: signed out) is not retried in the
// same run, and nothing is written.
func TestBackfillForgeProbesOnce(t *testing.T) {
	var calls atomic.Int32
	prev := forgeProbesClient
	defer func() { forgeProbesClient = prev }()
	forgeProbesClient = func(context.Context, *store.Root) (*haloapi.Client, error) {
		calls.Add(1)
		return nil, errors.New("signed out")
	}
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	const id = "5cdb5a55-0000-0000-0000-000000000002"
	if err := root.SaveMatchMeta(id, store.Match{MatchID: id, MapModule: "fo09_academy", MapAssetID: "asset", ImportedAt: "2026-01-01T00:00:00Z"}); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(variantPath(root, id, "stats-full.json"), []byte(`{"MatchInfo":{"MapVariant":{"AssetId":"asset","VersionId":"v1"}}}`)); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(variantPath(root, id, "map.mvar"), []byte("map")); err != nil {
		t.Fatal(err)
	}
	m, err := root.MatchMeta(id)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		if backfillForgeProbes(context.Background(), root, m) {
			t.Fatal("backfill without a client reported success")
		}
	}
	if calls.Load() != 1 {
		t.Fatalf("client asked %d times, want 1", calls.Load())
	}
	if hasMatchForgeProbes(root, id) {
		t.Fatal("probes written without a fetch")
	}
}
