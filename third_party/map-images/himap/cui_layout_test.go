// LOCAL-CHANGE (infinite-theater-3d): carried from the Library's mapextractor/internal/himap by
// tools/sync-library-himap.mjs at CuiLayoutSolverRevision (see third_party/README.md); do not edit.
package himap

import (
	"math"
	"strings"
	"testing"
)

func lbox(kind cuiLayoutKind, w, h float64, children ...*cuiLayoutBox) *cuiLayoutBox {
	return &cuiLayoutBox{Kind: kind, W: w, H: h, ScaleX: 1, ScaleY: 1, Children: children}
}

// TestLayoutSolver lays out a hand-built tree under the exe's rule (cui_layout.go): a padded
// layout container holding a bottom-right horizontal stack that resizes to content, with a
// negative gutter, a collapsed child, a vertical stack inside and a stretched child.
func TestLayoutSolver(t *testing.T) {
	a := lbox(cuiLayoutLeaf, 100, 50)
	a.MT = 10 // stacked h: cross axis aligned, margin_top shifts it
	hidden := lbox(cuiLayoutLeaf, 500, 500)
	hidden.Hidden, hidden.Collapse = true, true // takes no room and no gutter
	vTop := lbox(cuiLayoutLeaf, 40, 20)
	vBot := lbox(cuiLayoutLeaf, 60, 30)
	vBot.HA = 1 // aligned right across the vertical stack
	v := lbox(cuiLayoutStack, 0, 0, vTop, vBot)
	v.Orientation, v.ResizeW, v.ResizeH, v.GutterH = 0, true, true, 5
	row := lbox(cuiLayoutStack, 3840, 160, a, hidden, v)
	row.Orientation, row.ResizeW, row.ResizeH, row.GutterW = 1, true, true, -20
	row.HA, row.VA, row.MR, row.MB = 1, 1, 60, 145
	fill := lbox(cuiLayoutLeaf, 10, 10)
	fill.HA, fill.VA, fill.ML, fill.MR, fill.MT, fill.MB = -1, -1, 5, 5, 5, 5
	canvas := lbox(cuiLayoutOverlay, 3840, 2160, row, fill)
	canvas.HA, canvas.VA = 0.5, -1
	canvas.PL, canvas.PR, canvas.PT, canvas.PB = 120, 120, 120, 120

	cuiSolveLayout([]*cuiLayoutBox{canvas}, 3840, 2160)

	// v: width max(40, 60) = 60, height 20 + 5 + 30 = 55.
	if v.SW != 60 || v.SH != 55 {
		t.Fatalf("vertical stack %gx%g, want 60x55", v.SW, v.SH)
	}
	// row: width 100 + (-20) + 60 = 140 (the collapsed child adds nothing), height max(50+10, 55).
	if row.SW != 140 || row.SH != 60 {
		t.Fatalf("row %gx%g, want 140x60", row.SW, row.SH)
	}
	// row placed at origin 120 + align 1 x (room 3600 - (140 + 60)) = 3520; y 120 + (1920 - (60 + 145)) = 1835.
	if row.AX != 3520 || row.AY != 1835 {
		t.Fatalf("row at %g,%g, want 3520,1835", row.AX, row.AY)
	}
	// a: first in the row, margin_top 10.
	if a.AX != 3520 || a.AY != 1845 {
		t.Fatalf("a at %g,%g, want 3520,1845", a.AX, a.AY)
	}
	// v: cursor 100 + gutter -20 = 80.
	if v.AX != 3600 || v.AY != 1835 {
		t.Fatalf("v at %g,%g, want 3600,1835", v.AX, v.AY)
	}
	// vBot: second in v at 20 + 5, aligned right: 60 - 60 = 0.
	if vBot.AX != 3600 || vBot.AY != 1860 || vTop.AX != 3600 {
		t.Fatalf("vBot at %g,%g / vTop x %g", vBot.AX, vBot.AY, vTop.AX)
	}
	if !hidden.Collapsed {
		t.Fatalf("hidden child should be collapsed")
	}
	// fill stretches to the canvas room less its margins.
	if fill.AX != 125 || fill.AY != 125 || fill.AW != 3590 || fill.AH != 1910 {
		t.Fatalf("fill %g,%g %gx%g, want 125,125 3590x1910", fill.AX, fill.AY, fill.AW, fill.AH)
	}
}

// TestLayoutScaleAboutPivot: a container scaled 0.5 about its right-bottom pivot keeps that
// corner and scales its children with it.
func TestLayoutScaleAboutPivot(t *testing.T) {
	child := lbox(cuiLayoutLeaf, 100, 100)
	box := lbox(cuiLayoutOverlay, 200, 200, child)
	box.ScaleX, box.ScaleY, box.PivX, box.PivY = 0.5, 0.5, 1, 1
	cuiSolveLayout([]*cuiLayoutBox{box}, 1920, 1080)
	if box.AX != 100 || box.AY != 100 || box.AW != 100 || box.AH != 100 {
		t.Fatalf("box %g,%g %gx%g, want 100,100 100x100", box.AX, box.AY, box.AW, box.AH)
	}
	if child.AX != 100 || child.AY != 100 || child.AW != 50 {
		t.Fatalf("child %g,%g w %g, want 100,100 w 50", child.AX, child.AY, child.AW)
	}
}

// listProps are the slot list's own tag values (bd9fbb75 @d2ecc0): prop_orientation 3,
// prop_max_item_count 4, prop_resize_width_to_content 1.
func listProps() CuiProperties {
	re := func(n string, v float32) CuiReal { return CuiReal{Name: CuiID(n), Value: v} }
	return CuiProperties{Reals: []CuiReal{
		re("prop_orientation", 3), re("prop_max_item_count", 4), re("prop_resize_width_to_content", 1),
	}}
}

// TestLayoutListMeasure: a list measures its items (0x1415304e0: the stacked content measure,
// horizontal for a nonzero Orientation), not its authored width 240; the count is capped at
// MaxItemCount, and an empty list measures 0. In the slot cell (bd9fbb75 @112192, a layout
// container resized to content) the 150-wide box then sets the cell's width, not the list.
func TestLayoutListMeasure(t *testing.T) {
	for _, c := range []struct {
		items int
		want  float64
	}{{0, 0}, {1, 30}, {2, 60}, {4, 120}, {6, 120}} {
		item := lbox(cuiLayoutLeaf, 30, 5) // @badfb6: 30 x 5
		list := lbox(cuiLayoutLeaf, 240, 5, item)
		list.ResizeW, list.VA, list.HA, list.MT, list.MB = true, 1, 0.5, -15, -15
		cuiLayoutListItems(list, "d2ecc0", listProps(), cuiLayoutInputs{Items: map[string]int{"d2ecc0": c.items}})
		box := lbox(cuiLayoutOverlay, 150, 94) // @36f9e9: 150 x 94
		box.HA, box.VA = 0.5, 1
		cell := lbox(cuiLayoutOverlay, 240, 0, list, box)
		cell.ResizeW, cell.ResizeH = true, true
		cuiSolveLayout([]*cuiLayoutBox{cell}, 3840, 2160)
		if list.Kind != cuiLayoutStack || list.Orientation != 1 {
			t.Fatalf("%d items: list kind %v orientation %d, want a horizontal stack", c.items, list.Kind, list.Orientation)
		}
		if list.SW != c.want {
			t.Errorf("%d items: list width %g, want %g", c.items, list.SW, c.want)
		}
		if cell.SW != 150 {
			t.Errorf("%d items: cell width %g, want 150 (the box)", c.items, cell.SW)
		}
	}
}

// TestLayoutTextMeasure: a text that resizes to its text takes the width of its string in its
// face (advances x size / unitsPerEm, tracking in thousandths of an em between glyphs, kerning
// pairs) and one line's height. Sizes and tracking are the weapon slot's tag values (f79ae875:
// magazine digits size 70 tracking 2, the "+" text size 44 tracking 77).
func TestLayoutTextMeasure(t *testing.T) {
	f := &CuiLayoutFont{UnitsPerEm: 1000, Ascender: 900, Descender: -300, MissingAdvance: 400,
		Advance: map[rune]float64{'1': 480, '5': 520, '+': 600},
		Kern:    map[[2]rune]float64{{'1', '5'}: -20}}
	for _, c := range []struct {
		s              string
		size, tracking float64
		want           float64
	}{
		{"15", 70, 2, (480-20+520)*70.0/1000 + 2.0/1000*70},
		{"5", 70, -26, 520 * 70.0 / 1000},
		{"+", 44, 77, 600 * 44.0 / 1000},
		{"", 70, 2, 0},
		{"1?", 70, 0, (480 + 400) * 70.0 / 1000},
	} {
		w, _ := cuiLayoutTextWidth(f, c.s, c.size, c.tracking)
		if math.Abs(w-c.want) > 1e-9 {
			t.Errorf("%q size %g tracking %g: width %g, want %g", c.s, c.size, c.tracking, w, c.want)
		}
	}
	if h := cuiLayoutTextHeight(f, 70, true); math.Abs(h-84) > 1e-9 {
		t.Errorf("line height %g, want 84 (1200 x 70 / 1000)", h)
	}
	if h := cuiLayoutTextHeight(f, 70, false); math.Abs(h-63) > 1e-9 {
		t.Errorf("line height without descender %g, want 63", h)
	}
	// Through the element: resize to width and height, string given.
	re := func(n string, v float32) CuiReal { return CuiReal{Name: CuiID(n), Value: v} }
	p := CuiProperties{
		Reals: []CuiReal{re("prop_text_resize_to_width", 1), re("prop_text_resize_to_height", 1),
			re("prop_text_font_size", 70), re("prop_text_tracking_horizontal", 2), re("prop_text_include_descender", 1)},
		StringIDs: []CuiStringID{{Name: CuiID("typeface"), Value: CuiID("industry_book")}},
	}
	b := lbox(cuiLayoutLeaf, 50, 160)
	cuiLayoutTextMeasure(b, "937b23", p, cuiLayoutInputs{Texts: map[string]string{"937b23": "15"},
		Font: func(id uint32) (*CuiLayoutFont, bool) { return f, id == CuiID("industry_book") }})
	if want := (480-20+520)*70.0/1000 + 2.0/1000*70; math.Abs(b.W-want) > 1e-9 || math.Abs(b.H-84) > 1e-9 {
		t.Fatalf("element %gx%g, want %gx84", b.W, b.H, want)
	}
}

// TestLayoutJSONRecordIDs: a list's item copies get their own record ids ("~n"), and each record
// names its parent's id.
func TestLayoutJSONRecordIDs(t *testing.T) {
	item := lbox(cuiLayoutLeaf, 30, 5)
	item.Meta.ID = "00000000000000b1"
	list := lbox(cuiLayoutLeaf, 240, 5, item)
	list.Meta.ID = "00000000000000a1"
	list.ResizeW = true
	cuiLayoutListItems(list, "d2ecc0", listProps(), cuiLayoutInputs{Items: map[string]int{"d2ecc0": 3}})
	root := cuiSolveLayout([]*cuiLayoutBox{list}, 3840, 2160)
	js := cuiLayoutRecordsOf(root)
	if len(js) != 1 || len(js[0].Children) != 3 {
		t.Fatalf("records %+v", js)
	}
	want := []string{"00000000000000b1", "00000000000000b1~2", "00000000000000b1~3"}
	for i, c := range js[0].Children {
		if c.ID != want[i] || c.Parent != "00000000000000a1" {
			t.Errorf("item %d id %q parent %q, want %q under 00000000000000a1", i, c.ID, c.Parent, want[i])
		}
	}
	if !js[0].Container {
		t.Errorf("a list is a container")
	}
}

// layoutTestTree is a hand-built expanded tree: two instances of one template element (local id
// 0xaaaaaa) placed under different keys, and a quad.
func layoutTestTree() CuiTree {
	var tr CuiTree
	tr.Instances = append(tr.Instances, CuiInstance{Key: 0}, CuiInstance{Key: 0x1000000})
	tr.Nodes = append(tr.Nodes,
		CuiNode{ID: 0xaaaaaa, Instance: 0},
		CuiNode{ID: 0x1aaaaaa, Instance: 1},
		CuiNode{ID: 0xbbbbbb, Instance: 0},
	)
	tr.Nodes[0].Props.Reals = []CuiReal{{Name: CuiID("prop_padding_top"), Value: 150}}
	return tr
}

// TestLayoutSetsAndSprites pins a bound real on every instance of an element and a bound bitmap on
// a quad, and refuses an element that is not there.
func TestLayoutSetsAndSprites(t *testing.T) {
	tr := layoutTestTree()
	if err := cuiApplyLayoutSets(&tr, []string{"aaaaaa.prop_padding_top=0", "@aaaaaa.prop_scale_x=0.8"}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		p := tr.Nodes[i].Props
		if v, ok := p.Real("prop_padding_top"); !ok || v != 0 {
			t.Errorf("node %d padding_top = %v %v, want 0 (replaced, not appended)", i, v, ok)
		}
		if v, ok := p.Real("prop_scale_x"); !ok || math.Abs(float64(v)-0.8) > 1e-6 {
			t.Errorf("node %d scale_x = %v %v, want 0.8", i, v, ok)
		}
	}
	if n := len(tr.Nodes[0].Props.Reals); n != 2 {
		t.Errorf("node 0 has %d reals, want 2", n)
	}
	if err := cuiApplyLayoutSets(&tr, []string{"cccccc.prop_width=1"}); err == nil {
		t.Error("a -set on a missing element was accepted")
	}
	if err := cuiApplyLayoutSprites(&tr, []string{"bbbbbb=e39747c8:2"}); err != nil {
		t.Fatal(err)
	}
	p := tr.Nodes[2].Props
	ref, ok := p.TagRef("prop_bitmap_reference")
	if f, ok2 := p.Real("prop_sprite_frame"); !ok || ref.ID != 0xe39747c8 || !ok2 || f != 2 {
		t.Errorf("sprite = %08x %v, frame %v %v; want e39747c8 frame 2", ref.ID, ok, f, ok2)
	}
	// The quad built from those props takes the pinned record's size.
	p.Reals = append(p.Reals, CuiReal{Name: CuiID("prop_scale_to_bounds"), Value: 0})
	b := cuiLayoutBoxOf("fui_two_tone_gradient_quad_widget", "q", p, func(id uint32, frame int) (float64, float64, bool) {
		if id == 0xe39747c8 && frame == 2 {
			return 331, 112, true
		}
		return 0, 0, false
	})
	if b.W != 331 || b.H != 112 {
		t.Errorf("quad size %gx%g, want 331x112 (record 2)", b.W, b.H)
	}
	b.Bound = []string{"prop_padding_top <- decision_maker @913f68.prop_result"}
	if r := cuiLayoutRule(b, cuiLayoutOverlay, 0); !strings.Contains(r, "bound at run time: prop_padding_top") {
		t.Errorf("rule %q does not name the bound property", r)
	}
}

// TestLayoutSolveKeepsTree: SolveCuiLayout applies pinned values to a copy; the caller's tree
// keeps its own.
func TestLayoutSolveKeepsTree(t *testing.T) {
	tr := layoutTestTree()
	if _, err := SolveCuiLayout(tr, nil, CuiLayoutOptions{CanvasW: 1920, CanvasH: 1080,
		Sets: []string{"aaaaaa.prop_padding_top=0"}, Sprites: []string{"bbbbbb=e39747c8:2"}}); err != nil {
		t.Fatal(err)
	}
	if v, ok := tr.Nodes[0].Props.Real("prop_padding_top"); !ok || v != 150 {
		t.Errorf("caller's padding_top = %v %v, want 150", v, ok)
	}
	if len(tr.Nodes[2].Props.TagRefs) != 0 || len(tr.Nodes[2].Props.Reals) != 0 {
		t.Errorf("caller's quad changed: %+v", tr.Nodes[2].Props)
	}
}

// numericProps are a weapon corner digit's tag values (f79ae875): characterlist, tracking,
// paddingcount, paddingopacity 0.5, prop_scale_x/y, and the digit sheet bitm 704476dd.
func numericProps(chars string, tracking, paddingCount, scale float32, extra ...CuiString) CuiProperties {
	re := func(n string, v float32) CuiReal { return CuiReal{Name: CuiID(n), Value: v} }
	return CuiProperties{
		Reals:   []CuiReal{re("tracking", tracking), re("paddingopacity", 0.5), re("prop_scale_x", scale), re("prop_scale_y", scale)},
		Longs:   []CuiLong{{Name: CuiID("paddingcount"), Value: int32(paddingCount)}},
		Strings: append([]CuiString{{Name: CuiID("characterlist"), Value: chars}}, extra...),
		TagRefs: []CuiTagRefProperty{{Name: CuiID("prop_bitmap_reference"), Value: CuiTagRef{ID: 0x704476dd, Group: "bitm"}}},
	}
}

// numericInputs serve the digit sheet: 14 images of 64 x 64 (libtool bitmap 704476dd).
func numericInputs(local, text string) cuiLayoutInputs {
	return cuiLayoutInputs{
		Texts: map[string]string{local: text},
		BitmapSize: func(id uint32, frame int) (float64, float64, bool) {
			return 64, 64, id == 0x704476dd && frame >= 0 && frame < 14
		},
		BitmapCount: func(id uint32) (int, bool) { return 14, id == 0x704476dd },
	}
}

// numericBox builds a numeric display's box from its props and measures it.
func numericBox(p CuiProperties, local string, in cuiLayoutInputs) *cuiLayoutBox {
	b := cuiLayoutBoxOf("fui_numeric_display", "n", p, nil)
	cuiLayoutNumericMeasure(b, local, p, in)
	return b
}

func near(a, b float64) bool { return math.Abs(a-b) < 1e-4 }

// TestLayoutNumericWorkedExample is docs/research/hud-layout.md 4.6: the magazine "15" (sheet
// cells 64 x 64, scale 1, tracking -26) and the reserve "45" (scale 0.85, tracking -21). Each
// cell is the image size x scale; the pen moves by cell + tracking; width = the cells + (n - 1)
// x tracking, height = the largest cell.
func TestLayoutNumericWorkedExample(t *testing.T) {
	for _, c := range []struct {
		name, chars, text string
		tracking, scale   float32
		pens              []float64
		cell, w, h        float64
		images            []int
	}{
		{"magazine 15", "0123456789%", "15", -26, 1, []float64{0, 38}, 64, 102, 64, []int{1, 5}},
		{"reserve 45", "0123456789.", "45", -21, 0.85, []float64{0, 33.4}, 54.4, 87.8, 54.4, []int{4, 5}},
	} {
		b := numericBox(numericProps(c.chars, c.tracking, 2, c.scale), "ae9f62", numericInputs("ae9f62", c.text))
		n := b.Numeric
		if n == nil || !n.Measured || len(n.Glyphs) != len(c.pens) {
			t.Fatalf("%s: numeric %+v", c.name, n)
		}
		for i, g := range n.Glyphs {
			if g.Padding || g.Image != c.images[i] || g.Opacity != 1 || !near(g.Local[0], c.pens[i]) || g.Local[1] != 0 ||
				!near(g.Local[2], c.cell) || !near(g.Local[3], c.cell) {
				t.Errorf("%s glyph %d %+v, want image %d at %g, cell %g", c.name, i, g, c.images[i], c.pens[i], c.cell)
			}
		}
		if !near(b.W, c.w) || !near(b.H, c.h) || !near(n.Size[0], c.w) || !near(n.Size[1], c.h) {
			t.Errorf("%s: %gx%g (record %v), want %gx%g", c.name, b.W, b.H, n.Size, c.w, c.h)
		}
	}
	// The reserve laid out: the layout scales the widget by its 0.85 about pivot (0, 0.5), and
	// the glyph cells take that transform too (INFERRED), so a cell is 64 x 0.85 x 0.85 = 46.24
	// on the canvas; with glyphs_take_scale 0 it stays 54.4.
	for _, take := range []float32{1, 0} {
		p := numericProps("0123456789.", -21, 2, 0.85)
		p.Reals = append(p.Reals, CuiReal{Name: CuiID("prop_pivot_y"), Value: 0.5}, CuiReal{Name: CuiID("glyphs_take_scale"), Value: take})
		b := numericBox(p, "dc8486", numericInputs("dc8486", "45"))
		cuiSolveLayout([]*cuiLayoutBox{b}, 3840, 2160)
		g := b.Numeric.Glyphs[1]
		want := 54.4 * 0.85
		if take == 0 {
			want = 54.4
		}
		if !near(b.AW, 87.8*0.85) || !near(g.Cell[2], want) || !near(g.Cell[3], want) {
			t.Errorf("glyphs_take_scale %g: widget %gx%g, cell %v, want widget 74.63 wide and cell %g", take, b.AW, b.AH, g.Cell, want)
		}
		if take == 1 && !near(g.Cell[0], b.AX+33.4*0.85) {
			t.Errorf("second cell x %g, want %g", g.Cell[0], b.AX+33.4*0.85)
		}
	}
}

// TestLayoutNumericPadding: PaddingCount - len(text) copies of the padding character ("0" by
// default) come first, at PaddingOpacity, and count as glyphs; an empty padding character adds
// none; an empty text keeps the authored size.
func TestLayoutNumericPadding(t *testing.T) {
	b := numericBox(numericProps("0123456789%.+", -26, 4, 1), "4ddc67", numericInputs("4ddc67", "15"))
	n := b.Numeric
	if len(n.Glyphs) != 4 {
		t.Fatalf("%d glyphs, want 4", len(n.Glyphs))
	}
	for i, want := range []struct {
		char string
		pad  bool
		op   float64
		pen  float64
	}{{"0", true, 0.5, 0}, {"0", true, 0.5, 38}, {"1", false, 1, 76}, {"5", false, 1, 114}} {
		g := n.Glyphs[i]
		if g.Char != want.char || g.Padding != want.pad || g.Opacity != want.op || !near(g.Local[0], want.pen) {
			t.Errorf("glyph %d %+v, want %+v", i, g, want)
		}
	}
	if !near(b.W, 4*64-3*26) || b.H != 64 {
		t.Errorf("padded %gx%g, want 178x64", b.W, b.H)
	}
	b = numericBox(numericProps("0123456789%", -26, 4, 1, CuiString{Name: CuiID("paddingcharacter"), Value: ""}), "937b23", numericInputs("937b23", "15"))
	if len(b.Numeric.Glyphs) != 2 || !near(b.W, 102) {
		t.Errorf("empty padding character: %d glyphs, width %g; want 2, 102", len(b.Numeric.Glyphs), b.W)
	}
	b = numericBox(numericProps("0123456789%", -26, 2, 1), "937b23", numericInputs("937b23", ""))
	if b.Numeric.Measured || b.W != 240 || b.H != 160 {
		t.Errorf("empty text: measured %v, %gx%g; want the authored 240x160", b.Numeric.Measured, b.W, b.H)
	}
}

// TestLayoutNumericThreeDigits: a three-digit count is three cells (more than PaddingCount adds
// no padding), and a character not in the CharacterList places no quad: a zero cell that still
// moves the pen by the tracking.
func TestLayoutNumericThreeDigits(t *testing.T) {
	b := numericBox(numericProps("0123456789%", -26, 2, 1), "ae9f62", numericInputs("ae9f62", "120"))
	if len(b.Numeric.Glyphs) != 3 || !near(b.W, 3*64-2*26) || b.H != 64 {
		t.Errorf("\"120\": %d glyphs %gx%g, want 3, 140x64", len(b.Numeric.Glyphs), b.W, b.H)
	}
	if g := b.Numeric.Glyphs[2]; g.Image != 0 || !near(g.Local[0], 76) {
		t.Errorf("third glyph %+v, want image 0 at 76", g)
	}
	b = numericBox(numericProps("0123456789%", -26, 0, 1), "ae9f62", numericInputs("ae9f62", "1+5"))
	g := b.Numeric.Glyphs
	if len(g) != 3 || g[1].Image != -1 || g[1].Local[2] != 0 || !near(g[2].Local[0], 12) || !near(b.W, 76) {
		t.Errorf("\"1+5\": glyphs %+v width %g; want \"+\" empty, \"5\" at 12, width 76", g, b.W)
	}
	// An authored text is taken when none is given, and a bound asciitext says what it was taken as.
	p := numericProps("0123456789%", -26, 2, 1, CuiString{Name: CuiID("asciitext"), Value: "7"})
	b = cuiLayoutBoxOf("fui_numeric_display", "n", p, nil)
	b.Bound = []string{"asciitext <- layout_container_widget @f61b17.#eb870048"}
	in := numericInputs("x", "")
	in.Texts = nil
	cuiLayoutNumericMeasure(b, "ae9f62", p, in)
	if b.Numeric.Text != "7" || !strings.HasPrefix(b.Numeric.TextFrom, "authored asciitext") || b.BoundTaken["asciitext"].Value != "7" {
		t.Errorf("authored text: %q from %q, bound taken %+v", b.Numeric.Text, b.Numeric.TextFrom, b.BoundTaken)
	}
	if len(b.Numeric.Glyphs) != 2 || !b.Numeric.Glyphs[0].Padding {
		t.Errorf("\"7\" with paddingcount 2: glyphs %+v, want a padding 0 then 7", b.Numeric.Glyphs)
	}
}
