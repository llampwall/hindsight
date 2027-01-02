// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
	"github.com/llampwall/infinite-theater-3d/internal/store"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// TestForgeProbesPending: a Forge mesh waits for a rebuild only when it was built without the map's own
// light probes and a stored match holds them. The match list asks it for every built map, so a mesh that
// has its probes, a native map and a missing mesh are answered without listing the match store (a listing
// leaves its index file behind).
func TestForgeProbesPending(t *testing.T) {
	const id = "5cdb5a55-0000-0000-0000-000000000003"
	forge := store.Match{MatchID: id, MapModule: "fo09_academy", MapAssetID: "a54808fb-9bf5-432a-a3c3-f76cbea944c1", MapAssetVersion: "v1", ImportedAt: "2026-01-01T00:00:00Z"}
	for name, c := range map[string]struct {
		key            string
		noMesh         bool
		extras         map[string]any
		stored         bool // the stored match holds the map's probes
		pending, lists bool
	}{
		"built with its probes":              {key: meshKeyOf(forge), extras: map[string]any{mapmesh.ForgeProbesKey: true}, stored: true},
		"native map":                         {key: "sgh_blueprint", stored: true},
		"no mesh":                            {key: meshKeyOf(forge), noMesh: true, stored: true},
		"built without, a match holds them":  {key: meshKeyOf(forge), stored: true, pending: true, lists: true},
		"built without, no match holds them": {key: meshKeyOf(forge), lists: true},
	} {
		t.Run(name, func(t *testing.T) {
			data := t.TempDir()
			root, err := store.New(data)
			if err != nil {
				t.Fatal(err)
			}
			if err := root.SaveMatchMeta(id, forge); err != nil {
				t.Fatal(err)
			}
			if err := root.WriteFile(variantPath(root, id, "stats-full.json"), []byte(`{"MatchInfo":{"MapVariant":{"AssetId":"`+forge.MapAssetID+`","VersionId":"v1"}}}`)); err != nil {
				t.Fatal(err)
			}
			if err := root.WriteFile(variantPath(root, id, "map.mvar"), []byte("map")); err != nil {
				t.Fatal(err)
			}
			if c.stored {
				if err := root.WriteFile(variantPath(root, id, himap.FichierSondesForge), []byte("probes")); err != nil {
					t.Fatal(err)
				}
			}
			mesh := filepath.Join(t.TempDir(), "map.glb")
			if !c.noMesh {
				if err := os.WriteFile(mesh, formatGLB(t, mapmesh.BuildFormat, false, c.extras), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			// Saving the match wrote the index: a store opened without it writes it again when it lists.
			index := filepath.Join(root.MatchesDir(), store.IndexFileName)
			if err := os.Remove(index); err != nil {
				t.Fatal(err)
			}
			if root, err = store.New(data); err != nil {
				t.Fatal(err)
			}
			if got := forgeProbesPending(root, c.key, mesh); got != c.pending {
				t.Errorf("pending %v, want %v", got, c.pending)
			}
			if _, err := os.Stat(index); (err == nil) != c.lists {
				t.Errorf("listed the match store: %v, want %v", err == nil, c.lists)
			}
		})
	}
}
