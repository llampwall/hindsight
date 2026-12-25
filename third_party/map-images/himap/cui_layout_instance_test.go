// LOCAL-CHANGE (infinite-theater-3d): carried from the Library's mapextractor/internal/himap by
// tools/sync-library-himap.mjs at CuiLayoutSolverRevision (see third_party/README.md); do not edit.
package himap

import (
	"reflect"
	"strings"
	"testing"
)

// Instance-scoped layout inputs (CuiLayoutOptions, "<instance>/<local>"): a slot template placed
// twice under one top screen, as the weapon corner places its slot screen f79ae875 (local ids
// borrowed from it: root @f61b17, fill quad @3c4b57, magazine digits @ae9f62, and the abilities
// slot list @d2ecc0 with its item @badfb6), with a stowed-like state @75380a (root opacity 0.75
// and offset, fill opacity 1 and scale).
const (
	instTop, instSlot           = 10, 20
	instTopRoot, instTopDim     = 0x100000, 0x200000
	instKeyA, instKeyB          = 0x0a00000000111111, 0x0b00000000222222
	instRoot, instFill, instMag = 0xf61b17, 0x3c4b57, 0xae9f62
	instList, instItem          = 0xd2ecc0, 0xbadfb6
	instStowed                  = 0x75380a
)

func instTestTree() (CuiTree, map[uint32]CuiScreen) {
	re := func(n string, v float32) CuiReal { return CuiReal{Name: CuiID(n), Value: v} }
	w := func(n string) uint32 { return CuiID(n) }
	vals := func(id uint64, p CuiProperties) CuiComponentValues {
		return CuiComponentValues{ID: id, CuiProperties: p}
	}
	mag := numericProps("0123456789%", -26, 2, 1)
	list := listProps()
	list.Reals = append(list.Reals, re("prop_width", 240), re("prop_height", 5))
	key := func(id uint64, ms int32, props map[string]float32) CuiAnimatedComponent {
		c := CuiAnimatedComponent{ID: id, TotalMilliseconds: ms}
		for n, v := range props {
			c.Reals = append(c.Reals, CuiAnimatedProperty{Name: CuiID(n), Keys: []CuiKeyframe{{Duration: ms, Real: v}}})
		}
		return c
	}
	screens := map[uint32]CuiScreen{
		instSlot: {
			Components: []CuiComponent{
				{ID: instRoot, Type: w("layout_container_widget")},
				{ID: instFill, Type: w("fui_two_tone_gradient_quad_widget"), ParentID: instRoot, ChildOrder: 1},
				{ID: instMag, Type: w("fui_numeric_display"), ParentID: instRoot, ChildOrder: 2},
				{ID: instList, Type: w("viewonlylistwidget"), ParentID: instRoot, ChildOrder: 3},
				{ID: instItem, Type: w("viewonlylistitemwidget"), ParentID: instList},
			},
			Overlays: []CuiOverlay{{Components: []CuiComponentValues{
				vals(instRoot, CuiProperties{Reals: []CuiReal{re("prop_width", 600), re("prop_height", 200), re("prop_pivot_x", 1)}}),
				vals(instFill, CuiProperties{Reals: []CuiReal{re("prop_width", 331), re("prop_height", 112), re("prop_opacity", 0.5)}}),
				vals(instMag, mag),
				vals(instList, list),
				vals(instItem, CuiProperties{Reals: []CuiReal{re("prop_width", 30), re("prop_height", 5)}}),
			}}},
			StateGroups: []CuiStateGroup{{Name: w("#dc296dc0"), States: []CuiVisualState{{ID: instStowed,
				Animation: CuiAnimation{Components: []CuiAnimatedComponent{
					key(instRoot, 266, map[string]float32{"prop_opacity": 0.75, "prop_offset_x": -300}),
					key(instFill, 266, map[string]float32{"prop_opacity": 1, "prop_scale_x": 0.48, "prop_scale_y": 0.48}),
				}}}}}},
		},
		instTop: {
			Components: []CuiComponent{
				{ID: instTopRoot, Type: w("layout_container_widget")},
				{ID: instTopDim, Type: w("fui_text_widget"), ParentID: instTopRoot, ChildOrder: 9},
			},
			Templates: []CuiTemplate{
				{InstanceID: instKeyA, Screen: CuiTagRef{ID: instSlot}, ParentID: instTopRoot, ChildOrder: 1},
				{InstanceID: instKeyB, Screen: CuiTagRef{ID: instSlot}, ParentID: instTopRoot, ChildOrder: 2},
			},
			Overlays: []CuiOverlay{{Components: []CuiComponentValues{
				vals(instTopRoot, CuiProperties{Reals: []CuiReal{re("prop_width", 3840), re("prop_height", 2160)}}),
				vals(instTopDim, CuiProperties{Reals: []CuiReal{re("prop_opacity", 0.4)}}),
			}}},
		},
	}
	tr := ExpandCuiScreen(instTop, func(id uint32) (CuiScreen, bool) { s, ok := screens[id]; return s, ok })
	return tr, screens
}

// instSolve solves the test tree with the digit sheet served (numericInputs).
func instSolve(t *testing.T, o CuiLayoutOptions) CuiLayout {
	t.Helper()
	tr, screens := instTestTree()
	in := numericInputs("", "")
	o.CanvasW, o.CanvasH, o.BitmapSize, o.BitmapCount = 3840, 2160, in.BitmapSize, in.BitmapCount
	out, err := SolveCuiLayout(tr, screens, o)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// instRecord finds the record of local id `local` in instance `inst` ("" for the top screen).
func instRecord(recs []CuiLayoutRecord, inst, local string) (CuiLayoutRecord, bool) {
	for _, r := range recs {
		if r.Instance == inst && r.Local == "@"+local {
			return r, true
		}
		if f, ok := instRecord(r.Children, inst, local); ok {
			return f, true
		}
	}
	return CuiLayoutRecord{}, false
}

// instIDs are the two slot instances' composed root ids, A then B.
func instIDs(t *testing.T) (string, string) {
	t.Helper()
	tr, _ := instTestTree()
	refs := CuiLayoutInstances(tr)
	if len(refs) != 2 {
		t.Fatalf("instances %+v, want 2", refs)
	}
	a, b := refs[0], refs[1]
	if a.ID != cuiShort(instKeyA^instRoot) || b.ID != cuiShort(instKeyB^instRoot) || a.Name == "" || a.Host != a.ID {
		t.Fatalf("instances %+v: want roots %s, %s (key XOR local), host id = id under the top screen",
			refs, cuiShort(instKeyA^instRoot), cuiShort(instKeyB^instRoot))
	}
	return a.ID, b.ID
}

// TestLayoutInstanceState: slot B in the stowed state and slot A at rest in one solve gives A's
// records equal to the all-at-rest solve and B's equal to the all-stowed solve; every record names
// its instance.
func TestLayoutInstanceState(t *testing.T) {
	a, b := instIDs(t)
	rest := instSolve(t, CuiLayoutOptions{})
	stowed := instSolve(t, CuiLayoutOptions{States: []string{"75380a"}})
	mixed := instSolve(t, CuiLayoutOptions{States: []string{b + "/75380a"}})
	if len(mixed.StatesFound) != 1 || mixed.StatesFound[0] != b+"/75380a" {
		t.Fatalf("states found %v", mixed.StatesFound)
	}
	for _, c := range []struct {
		inst string
		want CuiLayout
	}{{a, rest}, {b, stowed}} {
		got, ok1 := instRecord(mixed.Records, c.inst, "f61b17")
		want, ok2 := instRecord(c.want.Records, c.inst, "f61b17")
		if !ok1 || !ok2 {
			t.Fatalf("instance %s: root record missing (%v %v)", c.inst, ok1, ok2)
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("instance %s: mixed solve's slot differs from the uniform solve's\n got %+v\nwant %+v", c.inst, got, want)
		}
	}
	ra, _ := instRecord(mixed.Records, a, "f61b17")
	rb, _ := instRecord(mixed.Records, b, "f61b17")
	if ra.Rect == rb.Rect || rb.Opacity != 0.75 || ra.Opacity != 1 {
		t.Errorf("A %v op %g, B %v op %g: B should be offset and at 0.75", ra.Rect, ra.Opacity, rb.Rect, rb.Opacity)
	}
	if top, ok := instRecord(mixed.Records, "", "100000"); !ok || top.Instance != "" {
		t.Errorf("top root %+v: no instance expected", top)
	}
}

// TestLayoutInstanceTextItems: different digits per slot, and a filled list in A beside an
// empty one in B, each equal to the matching half of the two uniform solves; a prefixed entry
// wins over an unprefixed one for its instance.
func TestLayoutInstanceTextItems(t *testing.T) {
	a, b := instIDs(t)
	u1 := instSolve(t, CuiLayoutOptions{Texts: map[string]string{"ae9f62": "15"}, Items: map[string]int{"d2ecc0": 1}})
	u2 := instSolve(t, CuiLayoutOptions{Texts: map[string]string{"ae9f62": "120"}, Items: map[string]int{"d2ecc0": 0}})
	mixed := instSolve(t, CuiLayoutOptions{
		Texts: map[string]string{"ae9f62": "7", a + "/ae9f62": "15", b + "/@ae9f62": "120"},
		Items: map[string]int{a + "/d2ecc0": 1, b + "/d2ecc0": 0},
	})
	for _, c := range []struct {
		inst string
		want CuiLayout
	}{{a, u1}, {b, u2}} {
		got, _ := instRecord(mixed.Records, c.inst, "f61b17")
		want, _ := instRecord(c.want.Records, c.inst, "f61b17")
		if !reflect.DeepEqual(got, want) {
			t.Errorf("instance %s: mixed solve's slot differs from the uniform solve's\n got %+v\nwant %+v", c.inst, got, want)
		}
	}
	ma, _ := instRecord(mixed.Records, a, "ae9f62")
	mb, _ := instRecord(mixed.Records, b, "ae9f62")
	la, _ := instRecord(mixed.Records, a, "d2ecc0")
	lb, _ := instRecord(mixed.Records, b, "d2ecc0")
	if ma.Numeric == nil || mb.Numeric == nil || ma.Numeric.Text != "15" || mb.Numeric.Text != "120" || len(la.Children) != 1 || len(lb.Children) != 0 {
		t.Errorf("A digits %+v items %d, B digits %+v items %d", ma.Numeric, len(la.Children), mb.Numeric, len(lb.Children))
	}
}

// TestLayoutInstanceSetsSprites: a prefixed -set and -sprite touch only their instance, after the
// unprefixed ones.
func TestLayoutInstanceSetsSprites(t *testing.T) {
	_, b := instIDs(t)
	tr, _ := instTestTree()
	err := cuiApplyLayoutSets(&tr, []string{b + "/3c4b57.prop_visible=0", "3c4b57.prop_visible=1"})
	if err != nil {
		t.Fatal(err)
	}
	if err := cuiApplyLayoutSprites(&tr, []string{b + "/3c4b57=bc17adf1:7", "3c4b57=e39747c8:2"}); err != nil {
		t.Fatal(err)
	}
	for _, n := range tr.Nodes {
		if tr.Local(&n) != instFill {
			continue
		}
		inB := cuiShort(tr.Instances[n.Instance].Key^instRoot) == b
		v, _ := n.Props.Real("prop_visible")
		ref, _ := n.Props.TagRef("prop_bitmap_reference")
		if inB && (v != 0 || ref.ID != 0xbc17adf1) || !inB && (v != 1 || ref.ID != 0xe39747c8) {
			t.Errorf("fill in B=%v: visible %g bitmap %08x", inB, v, ref.ID)
		}
	}
	if err := cuiApplyLayoutSets(&tr, []string{b + "/100000.prop_width=1"}); err == nil || !strings.Contains(err.Error(), "in instance") {
		t.Errorf("a prefixed -set on an element outside its instance: %v", err)
	}
}

// TestLayoutInstanceSettledOpacity: the stowed slot's fill settles at 0.75 x its own opacity (the
// slot root's state value), a record under unstated ancestors reads its own, and a hidden element
// settles at 0.
func TestLayoutInstanceSettledOpacity(t *testing.T) {
	a, b := instIDs(t)
	out := instSolve(t, CuiLayoutOptions{States: []string{b + "/75380a"}, Sets: []string{a + "/ae9f62.prop_visible=0"}})
	fb, _ := instRecord(out.Records, b, "3c4b57")
	if fb.Opacity != 1 || !near(fb.SettledOpacity, 0.75*fb.Opacity) {
		t.Errorf("stowed fill opacity %g settled %g, want 1 and 0.75", fb.Opacity, fb.SettledOpacity)
	}
	fa, _ := instRecord(out.Records, a, "3c4b57")
	if fa.Opacity != 0.5 || !near(fa.SettledOpacity, 0.5) {
		t.Errorf("rest fill opacity %g settled %g, want its own 0.5", fa.Opacity, fa.SettledOpacity)
	}
	dim, _ := instRecord(out.Records, "", "200000")
	if !near(dim.SettledOpacity, 0.4) {
		t.Errorf("top text settled %g, want its own 0.4", dim.SettledOpacity)
	}
	if ma, _ := instRecord(out.Records, a, "ae9f62"); ma.SettledOpacity != 0 || ma.Opacity != 1 {
		t.Errorf("hidden digits opacity %g settled %g, want 1 and 0", ma.Opacity, ma.SettledOpacity)
	}
}

// TestLayoutInstanceUnknown: a prefix that names no hosted instance is an error that lists them,
// for every input kind; the placing screen's numbering and the root's name are accepted.
func TestLayoutInstanceUnknown(t *testing.T) {
	a, b := instIDs(t)
	tr, screens := instTestTree()
	for _, o := range []CuiLayoutOptions{
		{States: []string{"abcdef/75380a"}},
		{Sets: []string{"abcdef/3c4b57.prop_opacity=1"}},
		{Sprites: []string{"abcdef/3c4b57=e39747c8:2"}},
		{Texts: map[string]string{"abcdef/ae9f62": "1"}},
		{Items: map[string]int{"abcdef/d2ecc0": 1}},
	} {
		o.CanvasW, o.CanvasH = 3840, 2160
		_, err := SolveCuiLayout(tr, screens, o)
		if err == nil || !strings.Contains(err.Error(), "abcdef") || !strings.Contains(err.Error(), a) || !strings.Contains(err.Error(), b) {
			t.Errorf("%+v: error %v, want one naming the prefix and both instances", o, err)
		}
	}
	refs := CuiLayoutInstances(tr)
	for _, tok := range []string{refs[1].Record, "@" + refs[1].Host, strings.ToUpper(refs[1].ID)} {
		if i, err := cuiLayoutResolveInstance(refs, tok); err != nil || i != refs[1].Index {
			t.Errorf("%q: %d %v, want instance %d", tok, i, err, refs[1].Index)
		}
	}
	if _, err := cuiLayoutResolveInstance(refs, refs[0].Name); err == nil {
		t.Errorf("a name both roots share must be ambiguous")
	}
}
