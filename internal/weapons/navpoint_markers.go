// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// navpoint_markers.go — WHERE AN OBJECT'S NAVPOINT STANDS (the Library's
// docs/research/objective-navpoint.md, section 6). The engine places a navpoint parented to an
// object (the exe's 0x1414723d0, CONFIRMED) at the navpoint's marker on that object, by default
// `chud_nav_point` (the global 0x144c297b4, set from the string at its initializer 0x140249940),
// the first instance the marker lookup returns; when the object also has a `head` marker, no higher
// than head + 0.125. Without the marker it falls back to the object's position. The waypoint over
// the CTF flag and the Oddball reads the objects' markers here; the Spartan's are body markers
// (held_equipment.go).

import (
	"context"
	"fmt"
	"log/slog"
	"slices"

	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// markerChudNavPoint is the navpoint's default marker, `chud_nav_point` (d8f9892c).
var markerChudNavPoint = uint32(mapvar.LabelHash("chud_nav_point"))

// readNavpointMarkers reads, for each objective object among the built weapon keys, its render
// model's chud_nav_point instances in model space (GLB axes). An object without a readable model or
// marker is left out (its waypoint then stands at the object's center).
func readNavpointMarkers(ctx context.Context, a *himap.Arsenal, keys []string) map[string][][3]float64 {
	out := map[string][][3]float64{}
	w := effectWriter{a: a, written: map[string]bool{}}
	name := fmt.Sprintf("%08x", markerChudNavPoint)
	for typ, id := range weaponicons.ObjectiveObjectIDs() {
		key := fmt.Sprintf("%08x", id)
		if !slices.Contains(keys, key) {
			continue
		}
		mode, ok := a.ModeleDeLArme(id)
		if !ok {
			slog.WarnContext(ctx, "objective object has no render model", "object", typ, "key", key)
			continue
		}
		pos, _, err := w.modelMarkers(mode, &himap.EffetParticules{}, markerChudNavPoint)
		if err != nil {
			slog.WarnContext(ctx, "objective object markers unreadable", "object", typ, "key", key, "err", err)
			continue
		}
		if p := pos[name]; len(p) > 0 {
			out[key] = p
		}
	}
	slog.InfoContext(ctx, "objective navpoint markers read", "objects", len(out))
	return out
}
