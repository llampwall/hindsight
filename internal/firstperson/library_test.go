// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package firstperson

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestFilterRoster — Build's key filter (Build only calls it with a non-empty Only): an
// Only list keeps only the roster weapons it names, in roster order, and marks the build
// partial; an Only key with no roster weapon is ignored; an Only list covering every roster
// weapon is the whole roster (not partial). Build itself needs the game install, so the
// filter is tested here at this seam.
func TestFilterRoster(t *testing.T) {
	roster := []himap.SourcesArme{{Arme: 0x0a}, {Arme: 0x0b}, {Arme: 0x0c}}
	keys, partial := filterRoster(roster, []string{"0000000b", "0000000a", "ffffffff"})
	if !reflect.DeepEqual(keys, []himap.SourcesArme{{Arme: 0x0a}, {Arme: 0x0b}}) || !partial {
		t.Fatalf("subset: keys=%v partial=%v, want [0a 0b] true", keys, partial)
	}
	keys, partial = filterRoster(roster, []string{"ffffffff"})
	if len(keys) != 0 || !partial {
		t.Fatalf("disjoint: keys=%v partial=%v, want [] true", keys, partial)
	}
	keys, partial = filterRoster(roster, []string{"0000000a", "0000000b", "0000000c"})
	if !reflect.DeepEqual(keys, roster) || partial {
		t.Fatalf("all: keys=%v partial=%v, want the whole roster, false", keys, partial)
	}
}

// TestFirstPersonLibraryPartial — the "partial" flag read for JobFirstPersonFull's readiness:
// a partial index is partial, an index without the field (every pre-change library) is not,
// an absent or unreadable index is not.
func TestFirstPersonLibraryPartial(t *testing.T) {
	dir := t.TempDir()
	if FirstPersonLibraryPartial(dir) {
		t.Fatal("missing index reported partial")
	}
	path := filepath.Join(dir, "first-person", "index.json")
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
		if got := FirstPersonLibraryPartial(dir); got != tc.want {
			t.Fatalf("%s: %v, want %v", tc.data, got, tc.want)
		}
	}
}
