// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

import (
	"encoding/json"
	"fmt"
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
					Text:    &himap.CuiLayoutText{Size: 70, ScaleX: 1, Justify: 2},
					Numeric: &himap.CuiLayoutNumeric{Bitmap: "704476dd", Characters: "0123456789%", PaddingCharacter: "0", PaddingOpacity: 0.5, PaddingCount: 2, Scale: [2]float64{1, 1}},
					Bound:   []himap.CuiLayoutBound{{Prop: "paddingcount", Source: "#4d1df888.#64aabf0b", TakenAs: 2.0}}},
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
	solve := func(o cornerSolve) (cornerFlat, error) {
		listW, fillW := 30.0, 264.0
		if n, ok := o.items[cornerSlotList]; ok && n == 0 {
			listW = 0
		}
		for _, s := range o.states {
			if strings.HasSuffix(s, "/"+stateSlotAway) {
				fillW = 127
			}
		}
		recs := cornerTestRecords(listW, 264)
		recs[1].Children = append(recs[1].Children, himap.CuiLayoutRecord{ID: "fill", Parent: "cradle", Local: "@" + slotFill, Screen: "f79ae875",
			Type: "fui_two_tone_gradient_quad_widget", Rect: [4]float64{0, 100, fillW, 90}, Opacity: 1, SettledOpacity: fillW / 264})
		return flattenLayout(recs), nil
	}
	l, err := buildCornerRecord(solve, 3, func(string) int { return 14 }, map[string]string{"a": "", "b": "", "d": ""})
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
	if l.Cases.Icons["1"].AwayA != nil {
		t.Errorf("awayA written though it equals away: %v", *l.Cases.Icons["1"].AwayA)
	}
	// Each slot case lists only what differs from base: the stowed cases move and dim the fill.
	if len(l.Cases.Slots) != 4 || len(l.Cases.Slots["a"].Rects) != 0 {
		t.Errorf("slots = %+v", l.Cases.Slots)
	}
	for _, k := range []string{"a+b", "b+a", "d"} {
		c := l.Cases.Slots[k]
		if c.Rects["fill"][2] != 127 || c.Settled["fill"] != 127.0/264 || len(c.Rects) != 1 {
			t.Errorf("slot case %s = %+v", k, c)
		}
	}
	if _, err := buildCornerRecord(solve, 1, nil, map[string]string{"a": ""}); err == nil {
		t.Error("a record without slot B's and D's instances was accepted")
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

// digitsTestSolve is a corner whose magazine digits `@937b23` measure their given text by the
// numeric rule (64-unit cells, tracking -26), so the row's divider moves with the count.
func digitsTestSolve(o cornerSolve) (cornerFlat, error) {
	recs := cornerTestRecords(30, 264)
	cradle := &recs[1]
	d := &cradle.Children[1]
	if text, ok := o.texts["937b23"]; ok {
		n := *d.Numeric
		n.Text, n.TextFrom, n.Measured = text, "given", true
		x := 0.0
		for i, ch := range text {
			if i > 0 {
				x += 64 - 26
			}
			n.Glyphs = append(n.Glyphs, himap.CuiLayoutGlyph{Char: string(ch), Image: int(ch - '0'), Opacity: 1,
				Local: [4]float64{x, 0, 64, 64}, Cell: [4]float64{d.Rect[0] + x, d.Rect[1], 64, 64}})
		}
		d.Numeric = &n
		d.Rect[2] = x + 64
		cradle.Children = append(cradle.Children, himap.CuiLayoutRecord{ID: "divider", Parent: "cradle", Local: "@0958ad",
			Type: "fui_textured_quad_widget", Rect: [4]float64{d.Rect[2] + 8, 100, 8, 82}, Opacity: 1})
	} else {
		cradle.Children = append(cradle.Children, himap.CuiLayoutRecord{ID: "divider", Parent: "cradle", Local: "@0958ad",
			Type: "fui_textured_quad_widget", Rect: [4]float64{58, 100, 8, 82}, Opacity: 1})
	}
	cradle.Children = append(cradle.Children, himap.CuiLayoutRecord{ID: "fill", Parent: "cradle", Local: "@" + slotFill,
		Type: "fui_two_tone_gradient_quad_widget", Rect: [4]float64{0, 100, 264, 90}, Opacity: 1})
	return flattenLayout(recs), nil
}

// TestCornerDigitsRecord: the record carries each numeric display's drawing inputs, one `ammo:`
// case per count length with the moved rectangles and every position's glyph cell, and the digit
// groups; the cells depend on the counts' lengths only.
func TestCornerDigitsRecord(t *testing.T) {
	l, err := buildCornerRecord(digitsTestSolve, 1, func(b string) int {
		if b == "704476dd" {
			return 14
		}
		return 0
	}, map[string]string{"a": "", "b": "", "d": ""})
	if err != nil {
		t.Fatal(err)
	}
	n := l.Widgets["digits"].Numeric
	if n == nil || n.Bitmap != "704476dd" || n.Images != 14 || n.Characters != "0123456789%" || n.PaddingOpacity != 0.5 ||
		n.PaddingCount != 2 || n.PaddingCountFrom != "#4d1df888.#64aabf0b" || n.PaddingCharacter != "0" {
		t.Fatalf("numeric = %+v", n)
	}
	if !strings.Contains(strings.Join(l.Widgets["digits"].Bound, ";"), "authored box until an ammo case") {
		t.Errorf("digits bound = %v", l.Widgets["digits"].Bound)
	}
	if len(l.Cases.Cradle) != ammoMaxChars*ammoMaxChars+ammoMaxSingle || len(l.Cases.Digits) != len(l.Cases.Cradle) {
		t.Fatalf("%d cradle, %d digits cases", len(l.Cases.Cradle), len(l.Cases.Digits))
	}
	for _, key := range []string{"ammo:1:1", "ammo:3:3", "ammo:2:1", "ammo:1", "ammo:4"} {
		if _, ok := l.Cases.Cradle[key]; !ok {
			t.Errorf("no case %s", key)
		}
	}
	if got := l.Cases.Digits["ammo:3:1"]["digits"]; len(got) != 3 || got[2] != [4]float64{76, 100, 64, 64} {
		t.Errorf("ammo:3:1 cells = %v", got)
	}
	if got := l.Cases.Cradle["ammo:3:1"]["divider"]; got != [4]float64{148, 100, 8, 82} {
		t.Errorf("ammo:3:1 divider = %v", got)
	}
	if got := l.Cases.Cradle["ammo:1:2"]["divider"]; got != [4]float64{72, 100, 8, 82} {
		t.Errorf("ammo:1:2 divider = %v", got)
	}
	if len(l.DigitGroups.Magazine) != 1 || l.DigitGroups.Magazine[0] != "digits" || len(l.Notes) == 0 {
		t.Errorf("groups %+v notes %v", l.DigitGroups, l.Notes)
	}
	if b := cornerDigitBitmaps(l); len(b) != 1 || b[0] != "704476dd" {
		t.Errorf("digit bitmaps = %v", b)
	}
	// Same lengths, other characters: the same cells.
	a, _ := digitsTestSolve(ammoSolve("15", "45"))
	b, _ := digitsTestSolve(ammoSolve("88", "88"))
	if fmt.Sprint(glyphCellsOf(a)) != fmt.Sprint(glyphCellsOf(b)) {
		t.Errorf("cells differ: %v / %v", glyphCellsOf(a), glyphCellsOf(b))
	}
}

// TestAmmoSolveInputs: each case's pins and texts are the Library's (docs/libtool.md "Ammo digits").
func TestAmmoSolveInputs(t *testing.T) {
	has := func(list []string, s string) bool {
		for _, v := range list {
			if v == s {
				return true
			}
		}
		return false
	}
	o := ammoSolve("15", "45")
	for _, s := range []string{"f3ade2.prop_padding_top=0", "2a3483.prop_visible=0", "45306a.prop_visible=0", "9bec7b.prop_visible=0",
		"4ddc67.paddingcount=2", "bed870.paddingcount=2", "937b23.paddingcount=2", "ae9f62.paddingcount=2"} {
		if !has(o.sets, s) {
			t.Errorf("15|45 lacks %s: %v", s, o.sets)
		}
	}
	for l, want := range map[string]string{"4ddc67": "15", "bed870": "15", "937b23": "15", "ae9f62": "15", "238ea3": "45", "dc8486": "45"} {
		if o.texts[l] != want {
			t.Errorf("15|45 text %s = %q", l, o.texts[l])
		}
	}
	s := ammoSolve("100", "")
	for _, p := range []string{"612f39.prop_visible=0", "0958ad.prop_visible=0", "3f1fb1.prop_visible=0", "2d352d.prop_visible=0", "4ddc67.paddingcount=3"} {
		if !has(s.sets, p) {
			t.Errorf("single lacks %s: %v", p, s.sets)
		}
	}
	if _, ok := s.texts["dc8486"]; ok || s.texts["bed870"] != "100" {
		t.Errorf("single texts = %v", s.texts)
	}
	if ammoKey(2, 3) != "ammo:2:3" || ammoKey(4, 0) != "ammo:4" {
		t.Error("ammo keys")
	}
}

// TestCornerDrawJoin: widgets per hosted instance join to their element's spec node; instances
// with the same values share one node, an instance whose values differ keeps its own, a list
// item copy ("~n") takes its template's, and the bindings the binds take are named.
func TestCornerDrawJoin(t *testing.T) {
	l := CornerLayout{Widgets: map[string]CornerWidget{
		"a1": {Name: "icon A"}, "a2": {Name: "icon B"}, "a3": {Name: "icon D"}, "p1~2": {Name: "pip item 2"},
	}}
	node := func(id string, op float64) cuiSpecNode {
		return cuiSpecNode{ID: id, Type: "fui_textured_quad_widget", Screen: "f79ae875", R: map[string]float64{"prop_opacity": op}}
	}
	inst := map[string]cuiSpecNode{
		"a1": node("f79ae875:0000000000bcee20", 1), "a2": node("f79ae875:0000000000bcee20", 1),
		"a3": node("f79ae875:0000000000bcee20", 0), "p1": node("bd9fbb75:0000000000aaaaaa", 1),
	}
	spec := cuiSpec{Binds: []cuiSpecBind{
		{Target: "f79ae875:0000000000bcee20", Prop: "prop_sprite_frame", Source: "#1358e45c", Ctx: true, Screen: "f79ae875"},
		{Target: "f79ae875:0000000000bcee20", Prop: "prop_sprite_frame", Source: "#1358e45c", Ctx: true, Screen: "f79ae875"},
		{Target: "x", Prop: "prop_data_context", Source: "#51418398", Screen: "869eb7e0"},
	}}
	grey := cuiSpecState{Group: "#g", Trigger: cuiSpecBind{Source: "#0156024e", Conv: 1, Ctx: true, Screen: "f79ae875"},
		Anim: cuiSpecAnim{Screen: "f79ae875", Tracks: []cuiSpecTrack{{Node: "f79ae875:0000000000d39bf8", Prop: "prop_tint_color", Color: true, Keys: [][]float64{{0, 1, 0.816, 0.816, 0.816}}}}}}
	opacityOnly := cuiSpecState{Group: "#g", Trigger: cuiSpecBind{Source: "#0156024e", Screen: "f79ae875"},
		Anim: cuiSpecAnim{Screen: "f79ae875", Tracks: []cuiSpecTrack{{Node: "f79ae875:0000000000d39bf8", Prop: "prop_opacity", Keys: [][]float64{{0, 1}}}}}}
	// The ability slot's empty state: State compared with 0 (conversion 2), its comparison kept.
	empty := cuiSpecState{Group: "#2eb73d1d", Trigger: cuiSpecBind{Source: "state", Conv: 2, Cmp: [][2]int32{{0, 0}}, Ctx: true, Screen: "bd9fbb75"},
		Anim: cuiSpecAnim{Screen: "bd9fbb75", Tracks: []cuiSpecTrack{{Node: "bd9fbb75:4de42b6148e383dc", Prop: "prop_tint_color", Color: true, Keys: [][]float64{{167, 1, 0.255, 0.29, 0.333}}}}}}
	spec.States = []cuiSpecState{grey, grey, opacityOnly, empty}
	if err := attachCornerDraw(&l, spec, func(id string) (cuiSpecNode, bool) { n, ok := inst[id]; return n, ok }); err != nil {
		t.Fatal(err)
	}
	// Only a state that sets a color is kept (once); its trigger's binding is named, its comparison kept.
	if len(l.Spec.States) != 2 || l.Spec.States[0].Trigger.Conv != 1 || l.Bindings["#0156024e"].Name != "IsWeaponSlotActive" {
		t.Fatalf("states %+v, binding %+v", l.Spec.States, l.Bindings["#0156024e"])
	}
	if c := l.Spec.States[1].Trigger.Cmp; len(c) != 1 || c[0] != [2]int32{0, 0} {
		t.Fatalf("empty state's comparison %v, want [[0 0]]", c)
	}
	if j, _ := json.Marshal(l.Spec.States[1].Trigger); !strings.Contains(string(j), `"cmp":[[0,0]]`) {
		t.Fatalf("trigger json %s", j)
	}
	if got := []string{l.Widgets["a1"].Node, l.Widgets["a2"].Node, l.Widgets["a3"].Node, l.Widgets["p1~2"].Node}; strings.Join(got, ",") !=
		"f79ae875:0000000000bcee20,f79ae875:0000000000bcee20,f79ae875:0000000000bcee20/a3,bd9fbb75:0000000000aaaaaa" {
		t.Fatalf("join: %v", got)
	}
	if len(l.Spec.Nodes) != 3 || len(l.Spec.Binds) != 2 {
		t.Fatalf("nodes %d binds %d, want 3 and 2", len(l.Spec.Nodes), len(l.Spec.Binds))
	}
	if b := l.Bindings["#1358e45c"]; b.Name != "SpriteFrameIndex" || b.Normal != 2 || b.Mark != "CONFIRMED" {
		t.Fatalf("binding: %+v", b)
	}
	if _, named := l.Bindings["#51418398"]; named {
		t.Fatal("a data context is not a named game-state binding")
	}
	if err := attachCornerDraw(&CornerLayout{Widgets: map[string]CornerWidget{"zz": {}}}, spec, func(string) (cuiSpecNode, bool) { return cuiSpecNode{}, false }); err == nil {
		t.Fatal("a widget the join cannot place must fail")
	}
}

// The corner's run-time item atlases are served: no spec node names them, and without them the
// held weapon's line art, the slot glyphs and the LB / RB labels draw nothing.
func TestCornerItemBitmaps(t *testing.T) {
	got := strings.Join(cornerItemBitmaps(), " ")
	if got != "1814877d a2dcd69e baf9c258 bc17adf1 c6b7ad41 e39747c8" {
		t.Fatalf("cornerItemBitmaps = %q", got)
	}
}
