// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// cornerTestRecords is a small solved corner: two ability slots (each a list) and a cradle with an
// icon quad. listW is the slot lists' width; iconW the icon quad's.
func cornerTestRecords(listW, iconW float64) []himap.CuiLayoutRecord {
	slot := func(id string, x float64) himap.CuiLayoutRecord {
		return himap.CuiLayoutRecord{ID: id, Local: cornerSlotLocal, Screen: cornerSlotScreen, Type: "layout_container_widget",
			Name: "slot", Rect: [4]float64{x, 0, 150, 94}, Opacity: 1, Children: []himap.CuiLayoutRecord{
				{ID: id + "l", Parent: id, Local: "@d2ecc0", Screen: cornerSlotScreen, Type: "viewonlylistwidget", Rect: [4]float64{x, 90, listW, 5}, Opacity: 1},
			}}
	}
	return []himap.CuiLayoutRecord{
		{ID: "root", Type: "stacked_layout_container_widget", Rect: [4]float64{0, 0, 300, 94}, Opacity: 1,
			Children: []himap.CuiLayoutRecord{slot("g", 0), slot("e", 150)}},
		{ID: "cradle", Local: "@f3ade2", Screen: "f79ae875", Type: "layout_container_widget", Rect: [4]float64{0, 100, iconW, 90}, Opacity: 1,
			Children: []himap.CuiLayoutRecord{
				{ID: "icon", Parent: "cradle", Local: "@18a444", Screen: "f79ae875", Type: "fui_two_tone_gradient_quad_widget", Rect: [4]float64{0, 100, iconW, 90}, Opacity: 1,
					Bound: []himap.CuiLayoutBound{{Prop: "prop_sprite_frame", Source: "x", TakenAs: 2.0}}},
				{ID: "digits", Parent: "cradle", Local: "@937b23", Screen: "f79ae875", Type: "fui_numeric_display", Rect: [4]float64{0, 100, 50, 160}, Opacity: 1,
					Text: &himap.CuiLayoutText{Size: 70, ScaleX: 1, Justify: 2}},
			}},
	}
}

// TestCornerRecordWriter writes every record as a widget, keyed by its unique id, and marks the
// numeric display's authored box and the pinned padding.
func TestCornerRecordWriter(t *testing.T) {
	f := flattenLayout(cornerTestRecords(30, 264))
	w := cornerWidgetsOf(f)
	if len(w) != 8 {
		t.Fatalf("%d widgets, want 8", len(w))
	}
	if w["gl"].Rect != [4]float64{0, 90, 30, 5} || w["gl"].Type != "viewonlylistwidget" {
		t.Errorf("gl = %+v", w["gl"])
	}
	if d := w["digits"]; d.Text == nil || d.Text.Justify != 2 || !strings.Contains(strings.Join(d.Bound, ";"), "authored box") {
		t.Errorf("digits = %+v", d)
	}
	if !strings.Contains(strings.Join(w["cradle"].Bound, ";"), "prop_padding_top pinned 0") {
		t.Errorf("cradle bound = %v", w["cradle"].Bound)
	}
	if !strings.Contains(strings.Join(w["icon"].Bound, ";"), "prop_sprite_frame <- x (taken as 2)") {
		t.Errorf("icon bound = %v", w["icon"].Bound)
	}
	if got := f.subtree("g"); len(got) != 2 || !got["gl"] {
		t.Errorf("subtree g = %v", got)
	}
}

// TestCornerCaseDiffs: each abilities case lists only the widgets it moves, and only within the slot
// its key empties.
func TestCornerCaseDiffs(t *testing.T) {
	cases, err := abilityCases(flattenLayout(cornerTestRecords(30, 264)), flattenLayout(cornerTestRecords(0, 264)))
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][]string{"g1e1": nil, "g0e1": {"gl"}, "g1e0": {"el"}, "g0e0": {"el", "gl"}}
	for key, ids := range want {
		c := cases[key]
		if len(c) != len(ids) {
			t.Errorf("%s lists %v, want %v", key, c, ids)
			continue
		}
		for _, id := range ids {
			if c[id][2] != 0 {
				t.Errorf("%s %s = %v, want width 0", key, id, c[id])
			}
		}
	}
	// A list that moves a widget outside its slot breaks the per-slot composition.
	bad := cornerTestRecords(0, 264)
	bad[1].Rect[0] = 5
	if _, err := abilityCases(flattenLayout(cornerTestRecords(30, 264)), flattenLayout(bad)); err == nil {
		t.Error("a move outside the slots was accepted")
	}
}

// TestCornerGroupsIndependent: an abilities case moves no cradle widget and a cradle case no
// abilities widget; a widget in both is refused.
func TestCornerGroupsIndependent(t *testing.T) {
	solve := func(states, sprites []string, items map[string]int) (cornerFlat, error) {
		listW, iconW := 30.0, 264.0
		if n, ok := items[cornerSlotList]; ok && n == 0 {
			listW = 0
		}
		for _, s := range states {
			if s == stateSlotAway {
				iconW = 127
			}
		}
		return flattenLayout(cornerTestRecords(listW, iconW)), nil
	}
	l, err := buildCornerRecord(solve, 3)
	if err != nil {
		t.Fatal(err)
	}
	cradle := flattenLayout(cornerTestRecords(30, 264)).subtree("cradle")
	for key, c := range l.Cases.Abilities {
		for id := range c {
			if cradle[id] {
				t.Errorf("abilities %s moves cradle widget %s", key, id)
			}
		}
	}
	if len(l.Cases.Icons) != 3 || l.Cases.Icons["1"].Active[2] != 264 || l.Cases.Icons["1"].Away[2] != 127 {
		t.Errorf("icons = %+v", l.Cases.Icons)
	}
	if l.Warp != weaponCornerWarp || l.Solver != himap.CuiLayoutSolverRevision {
		t.Errorf("warp %q solver %q", l.Warp, l.Solver)
	}
	if _, err := json.Marshal(l); err != nil {
		t.Fatal(err)
	}
	c := l.Cases
	c.Cradle = map[string]CornerRects{"away1": {"gl": {0, 0, 1, 1}}}
	if err := cornerGroupsIndependent(c); err == nil {
		t.Error("a widget in both groups was accepted")
	}
}
