// LOCAL-CHANGE (infinite-theater-3d): carried from the Library's mapextractor/internal/himap by
// tools/sync-library-himap.mjs at CuiLayoutSolverRevision (see third_party/README.md); do not edit.
// Package himap — cui_layout.go: every element's rectangle on screen, laid out by the game's own
// CUI layout rule (docs/SOLVED.md "HUD layout", the layout solver entry). SolveCuiLayout is the
// entry point; libtool's `cui <id> -layout` prints its records. The rule, read from the
// executable (installed build):
//
//   - Measure (vtable +0x150, base 0x141521a80): the authored width/height (constructor
//     0x14151fd80 defaults 240 x 160); an axis whose alignment is exactly -1 (flag bits 12/13,
//     setters 0x1415235a0/0x141523870) stretches to the room minus both margins; then clamped
//     at 0. A collapsed child (visible 0 and collapse-when-not-visible, 0x141521730) is 0 x 0.
//   - A layout container (0x141572db0) and a stacked container (0x1415730b0) that resize to
//     content (flag bits 22/23, vtable +0x228/+0x230; a stretched axis never resizes) measure
//     their children with 0 room on that axis and take padding + content: the largest child's
//     outer box (size + margins) for a layout container; for a stacked one the sum along the
//     stacking axis of outer box + gutter, less one gutter, and the largest across.
//   - Arrange: content origin (padding_left, padding_top) (0x141572ae0), room = size minus
//     padding (0x141572b50). Each child's position is origin + leading margin + alignment x
//     (room - outer box), the alignment term skipped at 0 and at -1 (0x141521830); its size is
//     the measured size. A layout container places every child that way in the same room
//     (0x1415721e0). A stacked container (0x141572540, orientation 0 = vertical with
//     gutterHeight, 1 = horizontal with gutterWidth, 0x1415a9e20/0x1415a9eb0) runs a cursor
//     from the origin: the child's position on the stacking axis is cursor + leading margin and
//     the cursor moves by outer box + gutter; the stacking-axis room is 0 (the share-out of
//     leftover room among stretched children runs only under flag bit 24, not identified);
//     across the axis the child is aligned as in a layout container.
//   - The result is written into the child's position_x/y (+0x18c/+0x1a8), so an authored
//     position on a laid-out child is the editor's last layout, not an input.
//   - Transform (0x141524395): translation = position + offset; pivot = pivot x size; scale about
//     the pivot (composition order INFERRED), parent transforms applied outward.
//   - The screen root is the layout resolution's canvas: 3840 x 2160 for Res4k, 1920 x 1080 for
//     Res1080p (0x141535d4d, 0x1415a27aa). The mapping of the canvas to a display (uniform scale
//     by height, centered) is INFERRED.
//
// This file and cui_layout_measure.go, cui_layout_states.go and cui_warp.go depend only on the
// standard library and on the CUI reader in this directory (CuiTree, CuiScreen, CuiProperties,
// CuiName, CuiID).
package himap

import (
	"fmt"
	"math"
	"strings"
)

// CuiLayoutOptions is what SolveCuiLayout needs besides the expanded tree and its screens.
//
// Instance scope: a template placed more than once (the weapon corner's slot screen three times)
// repeats its local ids, so an unprefixed input applies to every instance at once. Any entry of
// States, Sets and Sprites, and any key of Items and Texts, may instead start with
// "<instance>/", applying it only to the elements of that hosted instance and of the instances
// placed inside it: "d2bd2d/75380a" (States), "9c5dc4/ae9f62.prop_visible=0" (Sets),
// "6c839d/d2ecc0" (an Items or Texts key). <instance> is the instance root's composed id as the
// records carry it (CuiLayoutRecord.Instance, 6 hex digits, or the root's 16-digit record id),
// its id in the placing screen's numbering (the id that screen's bindings target), or the
// root's component name; CuiLayoutInstances lists them. A prefixed input wins over an
// unprefixed one for its instance (it is applied after; for Items and Texts the nearest
// instance's entry is taken). A prefix that names no hosted instance is an error that lists
// them.
type CuiLayoutOptions struct {
	// CanvasW and CanvasH are the layout canvas: 3840 x 2160 for a Res4k screen
	// (CuiScreen.LayoutType CuiLayoutRes4k), 1920 x 1080 for Res1080p.
	CanvasW, CanvasH float64
	// States are visual states (short local ids, a leading "@" allowed) whose settled values are
	// applied before the layout; SolveCuiLayout fails when none of them is in the tree.
	States []string
	// Sets pin a real a binding supplies at run time, "<local id>.<property>=<value>".
	Sets []string
	// Sprites pin the bitmap a binding supplies to a quad, "<local id>=<bitm id>:<record>".
	Sprites []string
	// Items is a list's item count, which its item source supplies at run time, by the list's
	// short local id (6 lower-case hex digits); an absent list takes 1.
	Items map[string]int
	// Texts is the string a text or numeric display shows at run time, by short local id; an
	// absent text takes its authored prop_ascii_text.
	Texts map[string]string
	// BitmapSize returns the size of a bitmap tag's record (ok false when unknown), for a quad
	// drawn at its bitmap's own size.
	BitmapSize func(id uint32, frame int) (w, h float64, ok bool)
	// BitmapCount returns a bitmap tag's image count (ok false when unknown). Optional: a
	// numeric display draws nothing for a character whose list index is not below it; without
	// it, a record BitmapSize does not know draws nothing.
	BitmapCount func(id uint32) (n int, ok bool)
	// Font returns the glyph metrics of the face a typeface string id names (ok false when no
	// font tag carries it), for a text that resizes to its string.
	Font func(typeface uint32) (*CuiLayoutFont, bool)
}

// CuiLayout is the result of SolveCuiLayout.
type CuiLayout struct {
	// StatesFound are the requested states the tree holds, in the order they were applied.
	StatesFound []string
	// Records are the top elements of the screen, each with its children.
	Records []CuiLayoutRecord
}

// SolveCuiLayout lays out an expanded screen (ExpandCuiScreen) on the canvas: it applies the
// requested states, pinned values and sprites to a copy of the tree (t is not changed), builds
// the layout boxes from the widgets' rest values, and returns every element's record. When none
// of the requested states is found it returns the (empty) StatesFound and an error.
func SolveCuiLayout(t CuiTree, screens map[uint32]CuiScreen, o CuiLayoutOptions) (CuiLayout, error) {
	t.Nodes = cuiLayoutCloneNodes(t.Nodes)
	var out CuiLayout
	if len(o.States) > 0 {
		found, err := cuiApplyLayoutStates(&t, screens, o.States)
		out.StatesFound = found
		if err != nil {
			return out, err
		}
		if len(out.StatesFound) == 0 {
			return out, fmt.Errorf("-state: none of %v in this tree (list with -states)", o.States)
		}
	}
	if err := cuiApplyLayoutSets(&t, o.Sets); err != nil {
		return out, err
	}
	if err := cuiApplyLayoutSprites(&t, o.Sprites); err != nil {
		return out, err
	}
	items, instItems, err := cuiLayoutScopeMap(&t, o.Items)
	if err != nil {
		return out, fmt.Errorf("-items %w", err)
	}
	texts, instTexts, err := cuiLayoutScopeMap(&t, o.Texts)
	if err != nil {
		return out, fmt.Errorf("-text %w", err)
	}
	in := cuiLayoutInputs{BitmapSize: o.BitmapSize, BitmapCount: o.BitmapCount, Items: items, Texts: texts, Font: o.Font,
		instItems: instItems, instTexts: instTexts, instIDs: map[int]string{}}
	for _, r := range CuiLayoutInstances(t) {
		in.instIDs[r.Index] = r.ID
	}
	root := cuiSolveLayout(cuiLayoutBoxes(t, in, cuiLayoutBound(t, screens)), o.CanvasW, o.CanvasH)
	out.Records = cuiLayoutRecordsOf(root)
	return out, nil
}

// cuiLayoutCloneNodes copies the nodes and the property lists the appliers change, so the
// caller's tree keeps its values.
func cuiLayoutCloneNodes(nodes []CuiNode) []CuiNode {
	out := append([]CuiNode(nil), nodes...)
	for i := range out {
		p := &out[i].Props
		p.Reals = append([]CuiReal(nil), p.Reals...)
		p.Longs = append([]CuiLong(nil), p.Longs...)
		p.TagRefs = append([]CuiTagRefProperty(nil), p.TagRefs...)
	}
	return out
}

// cuiLayoutKind is how a node places its children.
type cuiLayoutKind int

const (
	cuiLayoutLeaf    cuiLayoutKind = iota // a widget: children placed by the layout container rule (assumed)
	cuiLayoutOverlay                      // layout_container_widget
	cuiLayoutStack                        // stacked_layout_container_widget
)

// cuiLayoutBox is one element for the solver: its layout inputs (canvas units) and, after
// solving, its rectangle in its parent's space and on the canvas.
type cuiLayoutBox struct {
	Name, Type string
	Kind       cuiLayoutKind

	W, H             float64 // authored size
	ML, MR, MT, MB   float64 // margins
	HA, VA           float64 // alignment: 0 start, 0.5 center, 1 end, -1 stretch
	PL, PR, PT, PB   float64 // padding (containers)
	GutterW, GutterH float64
	Orientation      int // stacked: 0 vertical, 1 horizontal
	ResizeW, ResizeH bool
	Hidden, Collapse bool
	OffX, OffY       float64
	PivX, PivY       float64
	ScaleX, ScaleY   float64
	Rotated          bool
	SizeNote         string   // why the measured size may differ in game (text, bitmap size)
	Bound            []string // layout properties a binding drives at run time ("prop <- source")
	Taken            []string // what each run-time-bound value was taken as (item count, string)
	// BoundTaken is what a bound property was taken as when it is not its rest value (a numeric
	// display's text, a bound number's resting string), by property name.
	BoundTaken map[string]cuiLayoutTaken
	// Numeric is a numeric display's measure and glyphs (cells in its own space after the
	// measure, on the canvas after place).
	Numeric  *CuiLayoutNumeric
	Meta     cuiLayoutMeta
	Children []*cuiLayoutBox

	// Solved: position and size in the parent's content space, then the canvas rectangle.
	X, Y, SW, SH   float64
	AX, AY, AW, AH float64
	Collapsed      bool
}

func (b *cuiLayoutBox) collapsed() bool { return b.Hidden && b.Collapse }

// measure is the vtable +0x150 size of b in a room.
func (b *cuiLayoutBox) measure(rw, rh float64) (float64, float64) {
	if b.collapsed() {
		return 0, 0
	}
	w, h := b.W, b.H
	if b.HA == -1 {
		w = rw - b.ML - b.MR
	}
	if b.VA == -1 {
		h = rh - b.MT - b.MB
	}
	resizeW := b.ResizeW && b.HA != -1 && b.Kind != cuiLayoutLeaf
	resizeH := b.ResizeH && b.VA != -1 && b.Kind != cuiLayoutLeaf
	if resizeW || resizeH {
		irw, irh := w-b.PL-b.PR, h-b.PT-b.PB
		if resizeW {
			irw = 0
		}
		if resizeH {
			irh = 0
		}
		cw, ch := b.content(irw, irh)
		if resizeW {
			w = b.PL + b.PR + cw
		}
		if resizeH {
			h = b.PT + b.PB + ch
		}
	}
	return math.Max(w, 0), math.Max(h, 0)
}

// content is the size of b's children for resize-to-content.
func (b *cuiLayoutBox) content(rw, rh float64) (float64, float64) {
	var cw, ch float64
	for _, c := range b.Children {
		if c.collapsed() {
			continue
		}
		sw, sh := c.measure(rw, rh)
		fw, fh := sw+c.ML+c.MR, sh+c.MT+c.MB
		switch {
		case b.Kind == cuiLayoutStack && b.Orientation == 0:
			cw = math.Max(cw, fw+b.GutterW)
			ch += fh + b.GutterH
		case b.Kind == cuiLayoutStack:
			cw += fw + b.GutterW
			ch = math.Max(ch, fh+b.GutterH)
		default:
			cw, ch = math.Max(cw, fw), math.Max(ch, fh)
		}
	}
	if b.Kind == cuiLayoutStack {
		if cw > 0 {
			cw -= b.GutterW
		}
		if ch > 0 {
			ch -= b.GutterH
		}
	}
	return cw, ch
}

// align is the vtable +0x148 position of c with outer box (fw, fh) in a room at an origin.
func (c *cuiLayoutBox) align(ox, oy, rw, rh, fw, fh float64) (float64, float64) {
	x, y := ox+c.ML, oy+c.MT
	if c.HA != 0 && c.HA != -1 {
		x += c.HA * (rw - fw)
	}
	if c.VA != 0 && c.VA != -1 {
		y += c.VA * (rh - fh)
	}
	return x, y
}

// arrange places b's children inside b's solved size (SW, SH).
func (b *cuiLayoutBox) arrange() {
	ox, oy := b.PL, b.PT
	rw, rh := b.SW-b.PL-b.PR, b.SH-b.PT-b.PB
	if b.Kind != cuiLayoutStack {
		for _, c := range b.Children {
			if c.collapsed() {
				c.Collapsed = true
				continue
			}
			c.SW, c.SH = c.measure(rw, rh)
			c.X, c.Y = c.align(ox, oy, rw, rh, c.SW+c.ML+c.MR, c.SH+c.MT+c.MB)
			c.arrange()
		}
		return
	}
	vertical := b.Orientation == 0
	gutter := b.GutterW
	if vertical {
		gutter = b.GutterH
		rh = 0
	} else {
		rw = 0
	}
	cx, cy := ox, oy
	for _, c := range b.Children {
		if c.collapsed() {
			c.Collapsed = true
			continue
		}
		c.SW, c.SH = c.measure(rw, rh)
		fw, fh := c.SW+c.ML+c.MR, c.SH+c.MT+c.MB
		c.X, c.Y = c.align(cx, cy, rw, rh, fw, fh)
		if vertical {
			c.Y = cy + c.MT
			cy += fh + gutter
		} else {
			c.X = cx + c.ML
			cx += fw + gutter
		}
		c.arrange()
	}
}

// cuiLayoutAffine is x' = A*x + C, y' = B*y + D (no rotation).
type cuiLayoutAffine struct{ A, B, C, D float64 }

func (m cuiLayoutAffine) apply(x, y float64) (float64, float64) { return m.A*x + m.C, m.B*y + m.D }

// place fills the canvas rectangles under a parent transform.
func (b *cuiLayoutBox) place(parent cuiLayoutAffine) {
	px, py := b.PivX*b.SW, b.PivY*b.SH
	sx, sy := b.ScaleX, b.ScaleY
	// local: translate(position + offset) . translate(pivot) . scale . translate(-pivot)
	local := cuiLayoutAffine{A: sx, B: sy, C: b.X + b.OffX + px - sx*px, D: b.Y + b.OffY + py - sy*py}
	m := cuiLayoutAffine{A: parent.A * local.A, B: parent.B * local.B, C: parent.A*local.C + parent.C, D: parent.B*local.D + parent.D}
	x0, y0 := m.apply(0, 0)
	x1, y1 := m.apply(b.SW, b.SH)
	b.AX, b.AY, b.AW, b.AH = x0, y0, x1-x0, y1-y0
	if n := b.Numeric; n != nil {
		// The glyph quads are drawn in the widget's own space and take its transform, so its scale
		// enters twice (INFERRED, docs/research/hud-layout.md 4.6); without it, only the
		// translation (glyphs_take_scale 0).
		g := m
		if !n.GlyphsTakeScale {
			g = cuiLayoutAffine{A: parent.A, B: parent.B, C: parent.A*(b.X+b.OffX) + parent.C, D: parent.B*(b.Y+b.OffY) + parent.D}
		}
		n.Rect = [4]float64{b.AX, b.AY, b.AW, b.AH}
		for i := range n.Glyphs {
			l := n.Glyphs[i].Local
			gx0, gy0 := g.apply(l[0], l[1])
			gx1, gy1 := g.apply(l[0]+l[2], l[1]+l[3])
			n.Glyphs[i].Cell = [4]float64{gx0, gy0, gx1 - gx0, gy1 - gy0}
		}
	}
	for _, c := range b.Children {
		if !c.Collapsed {
			c.place(m)
		}
	}
}

// cuiSolveLayout lays out the roots on a canvas of cw x ch.
func cuiSolveLayout(roots []*cuiLayoutBox, cw, ch float64) *cuiLayoutBox {
	root := &cuiLayoutBox{Name: "screen", Type: "canvas", Kind: cuiLayoutOverlay, W: cw, H: ch, SW: cw, SH: ch, ScaleX: 1, ScaleY: 1, Children: roots}
	root.arrange()
	root.place(cuiLayoutAffine{A: 1, B: 1})
	return root
}

// cuiLayoutInputs is what a binding supplies at run time and the solver cannot read from the
// tags: a list's item count and a text's string (keyed by the element's short local id), and the
// glyph metrics of a typeface.
type cuiLayoutInputs struct {
	BitmapSize  func(id uint32, frame int) (float64, float64, bool)
	BitmapCount func(id uint32) (int, bool)
	Items       map[string]int    // list local id -> item count
	Texts       map[string]string // text local id -> the string shown
	Font        func(typeface uint32) (*CuiLayoutFont, bool)
	// instItems and instTexts are the instance-prefixed entries, by instance index then local id;
	// instIDs each hosted instance's composed root id (CuiLayoutRecord.Instance).
	instItems map[int]map[string]int
	instTexts map[int]map[string]string
	instIDs   map[int]string
}

// forNode is in with the nearest instance's prefixed item count and string for element nd (local
// id local) in place of the unprefixed ones; in itself when nothing is prefixed.
func (in cuiLayoutInputs) forNode(t *CuiTree, nd CuiNode, local string) cuiLayoutInputs {
	if len(in.instItems) == 0 && len(in.instTexts) == 0 {
		return in
	}
	out := in
	if v, ok := cuiLayoutNearest(t, nd.Instance, in.instItems, local); ok {
		m := map[string]int{local: v}
		for k, x := range in.Items {
			if k != local {
				m[k] = x
			}
		}
		out.Items = m
	}
	if v, ok := cuiLayoutNearest(t, nd.Instance, in.instTexts, local); ok {
		m := map[string]string{local: v}
		for k, x := range in.Texts {
			if k != local {
				m[k] = x
			}
		}
		out.Texts = m
	}
	return out
}

// cuiLayoutTaken is what a bound property was taken as, and why.
type cuiLayoutTaken struct {
	Value any
	Note  string
}

// cuiShort is the last 6 hex digits of a component id: the element's local id as -state, -set,
// -sprite, -items and -text name it.
func cuiShort(id uint64) string { return fmt.Sprintf("%06x", id&0xffffff) }

// cuiLayoutReal reads a real (or a long as a real) property, def when unset.
func cuiLayoutReal(p CuiProperties, prop string, def float64) float64 {
	if v, ok := p.Real(prop); ok {
		return float64(v)
	}
	if v, ok := p.Long(prop); ok {
		return float64(v)
	}
	return def
}

// cuiLayoutWidgetType reports whether a component type takes part in layout: every widget, and
// the numeric display (`fui_numeric_display`, a text widget showing a bound number: it carries
// the text properties and sizes to its glyphs like `fui_text_widget`).
func cuiLayoutWidgetType(typ string) bool {
	return strings.Contains(typ, "widget") || typ == "fui_numeric_display"
}

// cuiLayoutBoxes builds the solver's tree from an expanded screen (rest values only). Components
// that are not widgets (animation and event components) take no part in layout and are left
// out. in.BitmapSize returns a bitmap record's size (ok false when unknown).
func cuiLayoutBoxes(t CuiTree, in cuiLayoutInputs, bound map[uint64][]string) []*cuiLayoutBox {
	n := CuiName
	var build func(id uint64) []*cuiLayoutBox
	build = func(id uint64) []*cuiLayoutBox {
		var out []*cuiLayoutBox
		for _, i := range t.Children(id) {
			nd := t.Nodes[i]
			typ := n(nd.Type)
			if !cuiLayoutWidgetType(typ) {
				continue
			}
			local := cuiShort(t.Local(&nd))
			name := fmt.Sprintf("%s @%s [%08x]", n(nd.Name), local, nd.Screen)
			b := cuiLayoutBoxOf(typ, name, nd.Props, in.BitmapSize)
			b.Bound = bound[nd.ID]
			inN := in.forNode(&t, nd, local)
			switch {
			case typ == "fui_numeric_display":
				cuiLayoutNumericMeasure(b, local, nd.Props, inN)
			case cuiIsLayoutText(typ):
				cuiLayoutTextMeasure(b, local, nd.Props, inN)
			}
			b.Meta = cuiLayoutMetaOf(nd, local, b, inN)
			b.Meta.Instance = in.instIDs[nd.Instance]
			b.Children = build(nd.ID)
			if typ == "viewonlylistwidget" {
				cuiLayoutListItems(b, local, nd.Props, inN)
			}
			out = append(out, b)
		}
		return out
	}
	return build(0)
}

// cuiLayoutListItems turns a list's item template into its items. A `viewonlylistwidget`
// (vtable 0x1438421b0, constructor 0x14152dcb0) is a layout container whose children are the
// items it makes from its item source (`prop_item_source`, bound at run time), at most
// MaxItemCount (+0x8c8, getter 0x14152c740, `prop_max_item_count`). Its measure (vtable +0x150,
// 0x1415304e0) is the content measure of a layout container (0x141572db0, items overlaid) when
// ChildOrdering (+0x95c) is 3 and otherwise the stacked content measure (0x1415730b0) with mode 1
// (vertical) when Orientation (+0x960, `prop_orientation`) is 0 and mode 3 (horizontal) when it
// is not; its arrange (+0x188, 0x141532770) is the same choice of 0x1415721e0 / 0x141572540. It
// resizes to its content when ResizeWidthToContent / ResizeHeightToContent are set (flag bits
// 34/35, setter 0x14152d680, read through vtable +0x228/+0x230 = 0x1415307c0/0x1415307b0). So an
// empty list measures padding only (0 x 0 here), and n items measure n item boxes along the axis.
// The item count is bound at run time: Items supplies it; otherwise it is taken as 1 (the
// authored template once).
func cuiLayoutListItems(b *cuiLayoutBox, local string, p CuiProperties, in cuiLayoutInputs) {
	r := func(prop string, def float64) float64 { return cuiLayoutReal(p, prop, def) }
	b.Kind = cuiLayoutStack
	if r("prop_orientation", 0) != 0 {
		b.Orientation = 1
	} else {
		b.Orientation = 0
	}
	maxN := int(r("prop_max_item_count", 0))
	count, given := in.Items[local]
	if !given {
		count = 1
	}
	if maxN > 0 && count > maxN {
		count = maxN
	}
	if count < 0 {
		count = 0
	}
	how := "bound at run time, taken as 1"
	if given {
		how = fmt.Sprintf("given %d", in.Items[local])
	}
	b.Taken = append(b.Taken, fmt.Sprintf("item count %d (%s; max %d)", count, how, maxN))
	tmpl := b.Children
	b.Children = nil
	for i := 0; i < count; i++ {
		for _, c := range tmpl {
			if i == 0 {
				b.Children = append(b.Children, c)
				continue
			}
			b.Children = append(b.Children, c.clone(fmt.Sprintf(" item %d", i+1), i+1))
		}
	}
}

// clone copies a box tree for another list item.
func (b *cuiLayoutBox) clone(suffix string, item int) *cuiLayoutBox {
	c := *b
	c.Name = b.Name + suffix
	c.Meta.ID = fmt.Sprintf("%s~%d", b.Meta.ID, item)
	if b.Numeric != nil {
		n := *b.Numeric
		n.Glyphs = append([]CuiLayoutGlyph(nil), b.Numeric.Glyphs...)
		c.Numeric = &n
	}
	c.Children = nil
	for _, k := range b.Children {
		c.Children = append(c.Children, k.clone(suffix, item))
	}
	return &c
}

// cuiLayoutBoxOf reads one element's layout properties (defaults from constructor 0x14151fd80).
func cuiLayoutBoxOf(typ, name string, p CuiProperties, bitmapSize func(uint32, int) (float64, float64, bool)) *cuiLayoutBox {
	r := func(prop string, def float64) float64 { return cuiLayoutReal(p, prop, def) }
	b := &cuiLayoutBox{Name: name, Type: typ}
	switch typ {
	case "layout_container_widget":
		b.Kind = cuiLayoutOverlay
	case "stacked_layout_container_widget":
		b.Kind = cuiLayoutStack
	}
	b.W, b.H = r("prop_width", 240), r("prop_height", 160)
	b.ML, b.MR, b.MT, b.MB = r("prop_margin_left", 0), r("prop_margin_right", 0), r("prop_margin_top", 0), r("prop_margin_bottom", 0)
	b.HA, b.VA = r("prop_horizontal_alignment", 0), r("prop_vertical_alignment", 0)
	b.PL, b.PR, b.PT, b.PB = r("prop_padding_left", 0), r("prop_padding_right", 0), r("prop_padding_top", 0), r("prop_padding_bottom", 0)
	b.GutterW, b.GutterH = r("gutterwidth", 0), r("gutterheight", 0)
	b.Orientation = int(r("prop_orientation", 0))
	b.ResizeW, b.ResizeH = r("prop_resize_width_to_content", 0) != 0, r("prop_resize_height_to_content", 0) != 0
	b.Hidden = r("prop_visible", 1) == 0
	b.Collapse = r("prop_collapse_when_not_visible", 0) != 0
	b.OffX, b.OffY = r("prop_offset_x", 0), r("prop_offset_y", 0)
	b.PivX, b.PivY = r("prop_pivot_x", 0), r("prop_pivot_y", 0)
	b.ScaleX, b.ScaleY = r("prop_scale_x", 1), r("prop_scale_y", 1)
	b.Rotated = r("prop_rotation_z", 0) != 0
	switch {
	case cuiIsLayoutText(typ) && (r("prop_text_resize_to_width", 0) != 0 || r("prop_text_resize_to_height", 0) != 0):
		b.SizeNote = "text sized to its glyphs in game; authored size used"
	case strings.HasSuffix(typ, "quad_widget") && r("prop_scale_to_bounds", 1) == 0:
		// scale_to_bounds 0: the quad is its bitmap's own size (0x14157b910; read at 0x14157a620
		// two-tone, 0x14157c250 textured), whatever its width/height or stretch say.
		b.SizeNote = "scale_to_bounds 0: bitmap size"
		ref, ok := p.TagRef("prop_bitmap_reference")
		if !ok || bitmapSize == nil {
			b.SizeNote += " unknown (no bitmap); authored size used"
			break
		}
		w, h, ok := bitmapSize(ref.ID, int(r("prop_sprite_frame", 0)))
		if !ok {
			b.SizeNote += fmt.Sprintf(" unknown (bitm %08x unread); authored size used", ref.ID)
			break
		}
		b.W, b.H, b.HA, b.VA = w, h, cuiNotStretch(b.HA), cuiNotStretch(b.VA)
		b.SizeNote = fmt.Sprintf("scale_to_bounds 0: bitm %08x %gx%g", ref.ID, w, h)
	}
	return b
}

// cuiNotStretch keeps an alignment but drops stretch: a quad drawn at its bitmap size is placed
// at the start of its room on a stretched axis (INFERRED: the size function overrides the
// measured box, the -1 alignment term is skipped).
func cuiNotStretch(a float64) float64 {
	if a == -1 {
		return 0
	}
	return a
}

// cuiLayoutRule says how an element was placed: its parent's kind, alignment, margins, size
// source, padding, scale, offset, and what was bound at run time and taken as what.
func cuiLayoutRule(b *cuiLayoutBox, parentKind cuiLayoutKind, parentOrient int) string {
	var parts []string
	switch parentKind {
	case cuiLayoutStack:
		parts = append(parts, map[int]string{0: "stacked v", 1: "stacked h"}[parentOrient])
	case cuiLayoutOverlay:
		parts = append(parts, "layout")
	default:
		parts = append(parts, "under a widget (layout rule assumed)")
	}
	al := func(a float64) string {
		if a == -1 {
			return "stretch"
		}
		return fmt.Sprintf("%g", a)
	}
	parts = append(parts, "align "+al(b.HA)+"/"+al(b.VA))
	if b.ML != 0 || b.MR != 0 || b.MT != 0 || b.MB != 0 {
		parts = append(parts, fmt.Sprintf("margins %g,%g,%g,%g", b.ML, b.MR, b.MT, b.MB))
	}
	size := fmt.Sprintf("size %gx%g", b.W, b.H)
	if b.Kind != cuiLayoutLeaf && (b.ResizeW && b.HA != -1 || b.ResizeH && b.VA != -1) {
		size += " resized to content"
		switch {
		case b.ResizeW && b.HA != -1 && b.ResizeH && b.VA != -1:
		case b.ResizeW && b.HA != -1:
			size += " (w)"
		default:
			size += " (h)"
		}
	}
	parts = append(parts, size)
	if b.Kind == cuiLayoutStack {
		parts = append(parts, fmt.Sprintf("stack %s gutter %g", map[int]string{0: "v", 1: "h"}[b.Orientation], map[bool]float64{true: b.GutterH, false: b.GutterW}[b.Orientation == 0]))
	}
	if b.PL != 0 || b.PR != 0 || b.PT != 0 || b.PB != 0 {
		parts = append(parts, fmt.Sprintf("padding %g,%g,%g,%g", b.PL, b.PR, b.PT, b.PB))
	}
	if b.ScaleX != 1 || b.ScaleY != 1 {
		parts = append(parts, fmt.Sprintf("scale %g,%g about pivot %g,%g", b.ScaleX, b.ScaleY, b.PivX, b.PivY))
	}
	if b.OffX != 0 || b.OffY != 0 {
		parts = append(parts, fmt.Sprintf("offset %g,%g", b.OffX, b.OffY))
	}
	if b.Rotated {
		parts = append(parts, "rotated (not applied)")
	}
	if b.SizeNote != "" {
		parts = append(parts, b.SizeNote)
	}
	if len(b.Bound) > 0 {
		parts = append(parts, "bound at run time: "+strings.Join(b.Bound, ", "))
	}
	if len(b.Taken) > 0 {
		parts = append(parts, "taken as: "+strings.Join(b.Taken, ", "))
	}
	return strings.Join(parts, "; ")
}

// cuiLayoutMeta is what a record says about an element besides its rectangle.
type cuiLayoutMeta struct {
	ID       string
	Instance string // the hosted instance's composed root id ("" at the top level)
	Local    string
	Node     string
	Screen   string
	Anchor   CuiLayoutAnchor
	Opacity  float64
	Text     *CuiLayoutText
	Bitmap   *CuiLayoutBitmap
	Bound    []CuiLayoutBound
}

// CuiLayoutAnchor is where an element sits in its parent's room (0 start, 0.5 center, 1 end, -1
// stretch) and the pivot its scale is about (fractions of its own size).
type CuiLayoutAnchor struct {
	Align [2]float64 `json:"align"`
	Pivot [2]float64 `json:"pivot"`
}

// CuiLayoutText is a text's face and setting (text and numeric display widgets).
type CuiLayoutText struct {
	Font     string  `json:"font"`              // the typeface string id
	FontTag  string  `json:"fontTag,omitempty"` // the `font` tag the typeface names (when found)
	Size     float64 `json:"size"`              // prop_text_font_size
	Tracking float64 `json:"tracking"`          // prop_text_tracking_horizontal (thousandths of an em, INFERRED)
	ScaleX   float64 `json:"scaleX"`            // the widget's prop_scale_x
	Justify  float64 `json:"justify"`           // prop_text_horizontal_alignment as authored
	String   string  `json:"string,omitempty"`  // the string measured (given or authored)
	// A numeric display draws characters as frames of a sprite sheet.
	Characters   string  `json:"characters,omitempty"`   // characterlist
	DigitBitmap  string  `json:"digitBitmap,omitempty"`  // its prop_bitmap_reference
	DigitSpacing float64 `json:"digitSpacing,omitempty"` // its own `tracking`
}

// CuiLayoutBitmap is what a quad draws: a bitmap tag and record, or a binding's.
type CuiLayoutBitmap struct {
	Bitmap      string `json:"bitmap,omitempty"` // bitm GlobalID (the rest or pinned value)
	SpriteIndex int    `json:"spriteIndex"`      // prop_sprite_frame
	BoundBy     string `json:"boundBy,omitempty"`
}

// CuiLayoutBound is one layout property a binding drives and the value the solver took.
type CuiLayoutBound struct {
	Prop    string `json:"prop"`
	Source  string `json:"source"`
	TakenAs any    `json:"takenAs"`
	// Note says where TakenAs came from when it is not the rest value (given, authored, or an
	// INFERRED default and the option that overrides it).
	Note string `json:"note,omitempty"`
}

// cuiLayoutMetaOf reads an element's record fields.
func cuiLayoutMetaOf(nd CuiNode, local string, b *cuiLayoutBox, in cuiLayoutInputs) cuiLayoutMeta {
	n := CuiName
	p := nd.Props
	r := func(prop string, def float64) float64 { return cuiLayoutReal(p, prop, def) }
	m := cuiLayoutMeta{ID: fmt.Sprintf("%016x", nd.ID), Local: "@" + local, Node: n(nd.Name),
		Screen: fmt.Sprintf("%08x", nd.Screen), Opacity: r("prop_opacity", 1),
		Anchor: CuiLayoutAnchor{Align: [2]float64{b.HA, b.VA}, Pivot: [2]float64{b.PivX, b.PivY}}}
	value := func(prop string) any {
		if v, ok := p.Real(prop); ok {
			return float64(v)
		}
		if v, ok := p.Long(prop); ok {
			return v
		}
		if v, ok := p.TagRef(prop); ok {
			return fmt.Sprintf("%08x", v.ID)
		}
		for _, s := range p.StringIDs {
			if n(s.Name) == prop {
				return n(s.Value)
			}
		}
		return nil
	}
	boundBy := map[string]string{}
	for _, s := range b.Bound {
		prop, src, _ := strings.Cut(s, " <- ")
		boundBy[prop] = src
		e := CuiLayoutBound{Prop: prop, Source: src, TakenAs: value(prop)}
		if t, ok := b.BoundTaken[prop]; ok {
			e.TakenAs, e.Note = t.Value, t.Note
		}
		m.Bound = append(m.Bound, e)
	}
	if nm := b.Numeric; nm != nil && (nm.Scale[0] != 1 || nm.Scale[1] != 1) {
		take := 0
		if nm.GlyphsTakeScale {
			take = 1
		}
		m.Bound = append(m.Bound, CuiLayoutBound{Prop: "glyphs_take_scale", Source: "INFERRED: the glyph quads take the widget's transform, so its scale enters twice (the quad draw is not traced)",
			TakenAs: take, Note: fmt.Sprintf("INFERRED; override with -set=%s.glyphs_take_scale=0", local)})
	}
	if cuiIsLayoutText(b.Type) {
		t := &CuiLayoutText{Size: r("prop_text_font_size", 0), Tracking: r("prop_text_tracking_horizontal", 0),
			ScaleX: r("prop_scale_x", 1), Justify: r("prop_text_horizontal_alignment", 0)}
		for _, s := range p.StringIDs {
			if n(s.Name) == "typeface" {
				t.Font = n(s.Value)
				if in.Font != nil {
					if f, ok := in.Font(s.Value); ok {
						t.FontTag = fmt.Sprintf("%08x", f.Tag)
					}
				}
			}
		}
		if s, ok := in.Texts[local]; ok {
			t.String = s
		}
		for _, s := range p.Strings {
			switch n(s.Name) {
			case "prop_ascii_text":
				if t.String == "" {
					t.String = s.Value
				}
			case "characterlist":
				t.Characters = s.Value
			}
		}
		if t.Characters != "" {
			if ref, ok := p.TagRef("prop_bitmap_reference"); ok {
				t.DigitBitmap = fmt.Sprintf("%08x", ref.ID)
			}
			t.DigitSpacing = r("tracking", 0)
		}
		m.Text = t
	} else if ref, ok := p.TagRef("prop_bitmap_reference"); ok || boundBy["prop_bitmap_reference"] != "" {
		bm := &CuiLayoutBitmap{SpriteIndex: int(r("prop_sprite_frame", 0))}
		if ok && ref.ID != 0 && ref.ID != 0xffffffff {
			bm.Bitmap = fmt.Sprintf("%08x", ref.ID)
		}
		var by []string
		for _, prop := range []string{"prop_bitmap_reference", "prop_sprite_frame"} {
			if src := boundBy[prop]; src != "" {
				by = append(by, prop+" <- "+src)
			}
		}
		if len(by) > 0 {
			bm.BoundBy = "bound at run time: " + strings.Join(by, ", ")
		}
		m.Bitmap = bm
	}
	return m
}

// CuiLayoutRecord is one element as SolveCuiLayout lays it out.
type CuiLayoutRecord struct {
	// ID is the element's id in the top screen's namespace (16 hex digits, unique in the tree: a
	// template's elements get the instance's key), with "~n" for the nth item a list makes from
	// its template.
	ID string `json:"id"`
	// Parent is the parent element's ID ("" for a top element).
	Parent string `json:"parent,omitempty"`
	// Local is the id in the screen that defines it ("@" and 6 hex digits; repeats across
	// instances).
	Local string `json:"local,omitempty"`
	// Node is the component name (string id or its "#hash").
	Node string `json:"node,omitempty"`
	// Screen is the defining screen's GlobalID (8 hex digits).
	Screen string `json:"screen,omitempty"`
	// Instance is the hosted screen instance the element belongs to (the nearest one), named by
	// its root's composed id (6 hex digits, CuiLayoutInstance.ID; what an "<instance>/" input
	// prefix takes); "" for an element of the top screen.
	Instance string `json:"instance,omitempty"`
	// Type is the widget type; Name the element's display name ("<node> @<local> [<screen>]",
	// with " item n" on a list's item copies).
	Type string `json:"type"`
	Name string `json:"name"`
	// Container is set for a layout, stacked or list container.
	Container bool `json:"container,omitempty"`
	// Collapsed is set for a hidden element that collapses when not visible (Rect is then zero).
	Collapsed bool `json:"collapsed,omitempty"`
	// Rect is the element's rectangle on the canvas: x, y, width, height.
	Rect [4]float64 `json:"rect"`
	// Anchor is its alignment in its parent's room and its scale pivot.
	Anchor CuiLayoutAnchor `json:"anchor"`
	// Opacity is prop_opacity (1 when unset), after states and pinned values.
	Opacity float64 `json:"opacity"`
	// SettledOpacity is the opacity the element is drawn at: its own Opacity times every
	// ancestor's, and 0 when it or an ancestor is hidden (prop_visible 0). Not clamped: a product
	// above 1 is kept as authored (the slot roots' 1.1). The stowed weapon's state sets its slot
	// root to 0.75, so every element of that slot settles at 0.75 x its own.
	SettledOpacity float64 `json:"settledOpacity"`
	// Text is a text or numeric display's face and string.
	Text *CuiLayoutText `json:"text,omitempty"`
	// Bitmap is what a quad draws.
	Bitmap *CuiLayoutBitmap `json:"bitmap,omitempty"`
	// Numeric is a numeric display's measure: the text drawn, the size the widget wrote, and
	// every glyph's character, image and cell in order (docs/research/hud-layout.md section 4).
	Numeric *CuiLayoutNumeric `json:"numeric,omitempty"`
	// Bound lists the layout properties a binding drives at run time and the value taken.
	Bound []CuiLayoutBound `json:"bound,omitempty"`
	// TakenAs says what each run-time value without a given one was taken as.
	TakenAs []string `json:"takenAs,omitempty"`
	// Rule says how the element was placed (parent kind, alignment, margins, size source...).
	Rule     string            `json:"rule"`
	Children []CuiLayoutRecord `json:"children,omitempty"`
}

// cuiLayoutRecordsOf converts a solved tree to records (the canvas root itself is left out).
func cuiLayoutRecordsOf(root *cuiLayoutBox) []CuiLayoutRecord {
	var conv func(b *cuiLayoutBox, parent string, pk cuiLayoutKind, po int, parentOpacity float64) CuiLayoutRecord
	conv = func(b *cuiLayoutBox, parent string, pk cuiLayoutKind, po int, parentOpacity float64) CuiLayoutRecord {
		m := b.Meta
		settled := parentOpacity * m.Opacity
		if b.Hidden {
			settled = 0
		}
		j := CuiLayoutRecord{ID: m.ID, Parent: parent, Local: m.Local, Node: m.Node, Screen: m.Screen, Instance: m.Instance,
			Type: b.Type, Name: b.Name, Container: b.Kind != cuiLayoutLeaf, Collapsed: b.Collapsed,
			Anchor: m.Anchor, Opacity: m.Opacity, SettledOpacity: settled, Text: m.Text, Bitmap: m.Bitmap, Numeric: b.Numeric, Bound: m.Bound,
			TakenAs: b.Taken, Rule: cuiLayoutRule(b, pk, po),
			Rect: [4]float64{b.AX, b.AY, b.AW, b.AH}}
		for _, c := range b.Children {
			j.Children = append(j.Children, conv(c, m.ID, b.Kind, b.Orientation, settled))
		}
		return j
	}
	var out []CuiLayoutRecord
	for _, c := range root.Children {
		out = append(out, conv(c, "", cuiLayoutOverlay, 0, 1))
	}
	return out
}
