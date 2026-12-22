// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// TestRankedForCatalog — the ranked keys a catalog carries, in catalog order; a ranked key the
// catalog does not carry is not in the result.
func TestRankedForCatalog(t *testing.T) {
	catalog := []string{"zzz00000", "2b1824d5", "6acdc44d", "qqq11111", "5ac6cfb2"}
	got := RankedForCatalog(context.Background(), catalog)
	want := []string{"2b1824d5", "6acdc44d", "5ac6cfb2"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("RankedForCatalog = %v, want %v", got, want)
	}
	if got := RankedForCatalog(context.Background(), nil); len(got) != 0 {
		t.Fatalf("empty catalog: %v", got)
	}
}

// TestBuildKeysFor — Build's key filter: no Only writes the whole catalog (not partial); an
// Only list writes only the catalog keys it names, in catalog order, and marks the build
// partial; an Only list that matches nothing writes nothing (partial). Build itself needs the
// game install, so the filter is tested here at this seam.
func TestBuildKeysFor(t *testing.T) {
	catalog := []string{"a", "b", "c", "d"}
	keys, partial := buildKeysFor(catalog, nil)
	if !reflect.DeepEqual(keys, catalog) || partial {
		t.Fatalf("no Only: keys=%v partial=%v", keys, partial)
	}
	keys, partial = buildKeysFor(catalog, []string{"c", "a", "zzz"})
	if !reflect.DeepEqual(keys, []string{"a", "c"}) || !partial {
		t.Fatalf("subset: keys=%v partial=%v, want [a c] true", keys, partial)
	}
	keys, partial = buildKeysFor(catalog, []string{"zzz"})
	if len(keys) != 0 || !partial {
		t.Fatalf("disjoint: keys=%v partial=%v, want [] true", keys, partial)
	}
	keys, partial = buildKeysFor(nil, []string{"a"})
	if len(keys) != 0 || partial {
		t.Fatalf("empty catalog: keys=%v partial=%v, want [] false", keys, partial)
	}
}

// TestWeaponsLibraryPartial — the "partial" flag read for JobWeaponsFull's readiness: a
// partial index is partial, an index without the field (every pre-change library) is not, an
// absent or unreadable index is not.
func TestWeaponsLibraryPartial(t *testing.T) {
	dir := t.TempDir()
	if WeaponsLibraryPartial(dir) {
		t.Fatal("missing index reported partial")
	}
	path := filepath.Join(LibraryBuildDir(dir), "index.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		data string
		want bool
	}{{`{}`, false}, {`{"partial":false}`, false}, {`{"partial":true}`, true}, {`broken`, false}} {
		if err := os.WriteFile(path, []byte(tc.data), 0o644); err != nil {
			t.Fatal(err)
		}
		if got := WeaponsLibraryPartial(dir); got != tc.want {
			t.Fatalf("%s: %v, want %v", tc.data, got, tc.want)
		}
	}
}
