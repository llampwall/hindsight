// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// TestMapFileAddress — two matches on one map get one address, which serves the file and its
// ranges; after a rebuild the address changes and the old one is refused.
func TestMapFileAddress(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for id, module := range map[string]string{"aaa1": "map_one", "aaa2": "map_one", "aaa3": "map_two"} {
		if err := root.SaveMatchMeta(id, store.Match{MatchID: id, MapName: "M", MapModule: module, ImportedAt: "2026-01-01T00:00:00Z"}); err != nil {
			t.Fatal(err)
		}
	}
	write := func(module, body string) {
		p, err := root.MeshPath(module, meshjobs.QualityStandard)
		if err != nil {
			t.Fatal(err)
		}
		if err := root.WriteFile(p, []byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	write("map_one", "glTF-one")
	h := newTestHandlers(root, nil)
	address := func(id string) string {
		t.Helper()
		rec := get(t, h, "/api/matches/"+id+"/mesh/file", nil)
		var out struct{ Path string }
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil || out.Path == "" {
			t.Fatalf("%s: %d %s", id, rec.Code, rec.Body.String())
		}
		return out.Path
	}
	first := address("aaa1")
	if second := address("aaa2"); second != first {
		t.Fatalf("one map, two addresses: %s and %s", first, second)
	}
	if rec := get(t, h, first, map[string]string{"Range": "bytes=5-7"}); rec.Code != http.StatusPartialContent || rec.Body.String() != "one" {
		t.Fatalf("range = %d %q, want 206 one", rec.Code, rec.Body.String())
	}
	if rec := get(t, h, "/api/matches/aaa3/mesh/file", nil); rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "mesh_not_built") {
		t.Fatalf("unbuilt map = %d %s", rec.Code, rec.Body.String())
	}
	if rec := get(t, h, "/api/matches/nope/mesh/file", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown match = %d, want 404", rec.Code)
	}
	p, _ := root.MeshPath("map_one", meshjobs.QualityStandard)
	if err := os.Remove(p); err != nil {
		t.Fatal(err)
	}
	write("map_one", "glTF-one rebuilt")
	if address("aaa1") == first {
		t.Fatal("the address did not change with the file")
	}
	if rec := get(t, h, first, nil); rec.Code != http.StatusConflict {
		t.Fatalf("old address = %d, want 409", rec.Code)
	}
}
