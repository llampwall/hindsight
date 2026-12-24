// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

// hud_layout.go — the first-person HUD's weapon corner (CUI screen `ecab1ddc`) laid out by the
// Library's CUI layout solver (third_party/map-images/himap/cui_layout.go, carried at
// himap.CuiLayoutSolverRevision) into reticle-screens.json's `layout` block, in the shape the
// viewer's weaponCornerLayout.ts parses (parseCornerLayout). Rectangles are on the 3840 x 2160 HUD
// canvas, y down, not warped; the page warps them through `warp` (the HUD root `e23fce0c` hosts the
// corner under `fe55f816`, Library docs/SOLVED.md "HUD layout").

import (
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

const (
	weaponCornerScreen = 0xecab1ddc
	weaponCornerKey    = "ecab1ddc"
	weaponCornerWarp   = "fe55f816"
	// cornerIconFill is the weapon icon fill atlas the six icon quads draw a frame of (the frame is
	// the weapon's UI sprite index, the bitmap record).
	cornerIconFill = 0xe39747c8
	// cornerSlotList is the ability slot's list `@d2ecc0` (`bd9fbb75`, view-only list, horizontal,
	// max 4); an empty list measures 0 (Library docs/research/hud-layout.md section 1).
	cornerSlotList = "d2ecc0"
	// cornerSlotLocal is each ability slot instance's root `@e383dc` (`bd9fbb75`).
	cornerSlotLocal  = "@e383dc"
	cornerSlotScreen = "bd9fbb75"
	stateSlotActive  = "f8b2f0"
	stateSlotAway    = "75380a"
)

// cornerIconQuads are the six weapon icon quads under `@f3ade2` in `f79ae875`.
var cornerIconQuads = []string{"18a444", "cb182e", "3c4b57", "bcee20", "d0b683", "30244a"}

// cornerSets pin the run-time values the corner's case does not decide: `@f3ade2`'s
// prop_padding_top is the result of decision maker `@913f68` (then 0, no else), taken as 0
// (INFERRED: the condition holds while a weapon is shown; the false branch's effect is not read).
var cornerSets = []string{"f3ade2.prop_padding_top=0"}

// The ammo row `@192a1d` (Library docs/research/hud-layout.md 4.5): the single-count group and its
// digits, the magazine group and its digits, the divider, the reserve group and its digits, and the
// three infinity quads. Each digit pair is the drawn digits and their glow copy.
const (
	ammoSingleGroup  = "2a3483"
	ammoMagGroup     = "612f39"
	ammoDivider      = "0958ad"
	ammoReserveGroup = "3f1fb1"
	ammoInfMag       = "45306a"
	ammoInfReserve   = "9bec7b"
	ammoInfSingle    = "2d352d"
	// ammoMaxChars is the most characters a magazine or reserve count case is solved for, and
	// ammoMaxSingle for the single count (its padding count is authored 4: "100%").
	ammoMaxChars  = 3
	ammoMaxSingle = 4
)

var (
	ammoSingleDigits  = []string{"4ddc67", "bed870"}
	ammoMagDigits     = []string{"937b23", "ae9f62"}
	ammoReserveDigits = []string{"238ea3", "dc8486"}
)

// cornerNotes are the INFERRED inputs the digit cases rest on (Library hud-layout.md 4.5 to 4.8).
var cornerNotes = []string{
	"digits: INFERRED the glyph quads take the widget's transform, so a scaled widget's scale enters twice (the reserve's 0.85; the quad draw is not traced)",
	"digits: INFERRED the reserve's hidden pickup spacer @6eef23 holds one digit at rest (#4d82700b); with three digits the row moves left",
	"digits: INFERRED paddingcount (#64aabf0b, on the single-count and magazine digits) is the magazine size's digit count; cases are solved without padding glyphs, keyed by positions = max(text length, padding count)",
	"digits: INFERRED #dd358ccd set = single count only (no reserve), #68fb6e7d = bottomless magazine, #b218e49d = infinite reserve",
}

// CornerNumeric is a numeric display's drawing inputs (CornerNumeric in the page model): each
// character is the image at its index in Characters (first match; -1 or not below Images: no quad),
// leading padding glyphs are PaddingCharacter at PaddingOpacity, and the cells per position come
// from the record's `digits` cases.
type CornerNumeric struct {
	Bitmap           string  `json:"bitmap"`
	Images           int     `json:"images"`
	Characters       string  `json:"characters"`
	PaddingCharacter string  `json:"paddingCharacter"`
	PaddingOpacity   float64 `json:"paddingOpacity"`
	// PaddingCount is the authored count; PaddingCountFrom the binding that drives it at run time.
	PaddingCount     int        `json:"paddingCount"`
	PaddingCountFrom string     `json:"paddingCountFrom,omitempty"`
	Tracking         float64    `json:"tracking"`
	Scale            [2]float64 `json:"scale"`
	GlyphsTakeScale  bool       `json:"glyphsTakeScale"`
}

// CornerDigitGroups are the numeric display widget ids of each count (every instance; each group
// holds the drawn digits and their glow copy).
type CornerDigitGroups struct {
	Single   []string `json:"single"`
	Magazine []string `json:"magazine"`
	Reserve  []string `json:"reserve"`
}

// CornerGlyphCells are one case's glyph cells per numeric display widget, one canvas rectangle per
// position in drawing order (characters are the page's).
type CornerGlyphCells map[string][][4]float64

// CornerText is a text widget's setting (CornerTextStyle in the page model).
type CornerText struct {
	Size     float64 `json:"size"`
	Tracking float64 `json:"tracking"`
	ScaleX   float64 `json:"scaleX"`
	Justify  float64 `json:"justify"`
}

// CornerWidget is one solved element (CornerWidget in the page model).
type CornerWidget struct {
	Name    string      `json:"name"`
	Type    string      `json:"type"`
	Rect    [4]float64  `json:"rect"`
	Anchor  [2]float64  `json:"anchor"`
	Opacity float64     `json:"opacity"`
	Text    *CornerText `json:"text,omitempty"`
	// Numeric is a numeric display's drawing inputs.
	Numeric *CornerNumeric `json:"numeric,omitempty"`
	// Bound lists what a binding drives at run time and what the solver took for it, and any value
	// taken without one ("taken as: ...").
	Bound []string `json:"bound,omitempty"`
}

// CornerRects is one case: only the widgets whose rectangles it changes.
type CornerRects map[string][4]float64

// CornerIconBoxes are the held (active) and the away icon box for one sprite index.
type CornerIconBoxes struct {
	Active [4]float64 `json:"active"`
	Away   [4]float64 `json:"away"`
}

// CornerCases are the case groups; abilities and cradle are independent (no widget in both).
type CornerCases struct {
	Abilities map[string]CornerRects     `json:"abilities"`
	Cradle    map[string]CornerRects     `json:"cradle"`
	Icons     map[string]CornerIconBoxes `json:"icons"`
	// Digits are the glyph cells of each `ammo:` cradle case (same keys).
	Digits map[string]CornerGlyphCells `json:"digits"`
}

// CornerLayout is the weapon corner's record (CornerLayout in the page model).
type CornerLayout struct {
	Warp    string                  `json:"warp"`
	Solver  string                  `json:"solver"`
	Widgets map[string]CornerWidget `json:"widgets"`
	Cases   CornerCases             `json:"cases"`
	// DigitGroups name the numeric displays of each count; Notes the INFERRED inputs.
	DigitGroups CornerDigitGroups `json:"digitGroups"`
	Notes       []string          `json:"notes,omitempty"`
}

// cornerFlat is a solved tree by record id, in tree order.
type cornerFlat struct {
	order []string
	recs  map[string]himap.CuiLayoutRecord
}

func flattenLayout(records []himap.CuiLayoutRecord) cornerFlat {
	f := cornerFlat{recs: map[string]himap.CuiLayoutRecord{}}
	var walk func(rs []himap.CuiLayoutRecord)
	walk = func(rs []himap.CuiLayoutRecord) {
		for _, r := range rs {
			f.order = append(f.order, r.ID)
			kids := r.Children
			r.Children = nil
			f.recs[r.ID] = r
			walk(kids)
		}
	}
	walk(records)
	return f
}

// subtree is the ids of the records under (and including) id.
func (f cornerFlat) subtree(id string) map[string]bool {
	out := map[string]bool{id: true}
	for changed := true; changed; {
		changed = false
		for _, k := range f.order {
			if !out[k] && out[f.recs[k].Parent] {
				out[k] = true
				changed = true
			}
		}
	}
	return out
}

// find is the ids of the records with the local id (and screen, when given), in tree order.
func (f cornerFlat) find(local, screen string) []string {
	var out []string
	for _, k := range f.order {
		r := f.recs[k]
		if r.Local == local && (screen == "" || r.Screen == screen) {
			out = append(out, k)
		}
	}
	return out
}

// cornerWidgetsOf writes every solved record as a widget.
func cornerWidgetsOf(f cornerFlat) map[string]CornerWidget {
	out := map[string]CornerWidget{}
	for _, k := range f.order {
		r := f.recs[k]
		w := CornerWidget{Name: r.Name, Type: r.Type, Rect: r.Rect, Anchor: r.Anchor.Align, Opacity: r.Opacity}
		if r.Text != nil {
			w.Text = &CornerText{Size: r.Text.Size, Tracking: r.Text.Tracking, ScaleX: r.Text.ScaleX, Justify: r.Text.Justify}
		}
		for _, b := range r.Bound {
			s := fmt.Sprintf("%s <- %s (taken as %v)", b.Prop, b.Source, b.TakenAs)
			if b.Note != "" {
				s += " [" + b.Note + "]"
			}
			w.Bound = append(w.Bound, s)
		}
		for _, t := range r.TakenAs {
			w.Bound = append(w.Bound, "taken as: "+t)
		}
		if n := r.Numeric; n != nil {
			w.Numeric = numericOf(r)
			if !n.Measured {
				// The shown text is bound at run time: the base keeps the authored box, and each
				// `ammo:` case gives the measured rectangle and glyph cells.
				w.Bound = append(w.Bound, "rect: authored box until an ammo case measures the text")
			}
		}
		if r.Local == "@f3ade2" {
			w.Bound = append(w.Bound, "prop_padding_top pinned 0 (INFERRED: decision maker @913f68 holds while a weapon is shown)")
		}
		out[k] = w
	}
	return out
}

// numericOf is a numeric display record's drawing inputs (Images is filled by the record builder).
func numericOf(r himap.CuiLayoutRecord) *CornerNumeric {
	n := r.Numeric
	out := &CornerNumeric{Bitmap: n.Bitmap, Characters: n.Characters, PaddingCharacter: n.PaddingCharacter,
		PaddingOpacity: n.PaddingOpacity, PaddingCount: n.PaddingCount, Tracking: n.Tracking, Scale: n.Scale,
		GlyphsTakeScale: n.GlyphsTakeScale}
	for _, b := range r.Bound {
		if b.Prop == "paddingcount" {
			out.PaddingCountFrom = b.Source
		}
	}
	return out
}

// ammoSolve is the solve of one ammo case (Library docs/libtool.md "Ammo digits"): mag | res, or
// the single count when res is empty. Every count is given to the digits that show it and padded
// to its own length (no padding glyphs), so the cells depend only on the character counts; the
// magazine count fills the single-count and the magazine digits both, and the hidden group's
// height still sets the row's.
func ammoSolve(mag, res string) cornerSolve {
	o := cornerSolve{texts: map[string]string{}}
	o.sets = append(o.sets, cornerSets...)
	if res == "" {
		o.sets = append(o.sets, ammoMagGroup+".prop_visible=0", ammoDivider+".prop_visible=0",
			ammoReserveGroup+".prop_visible=0", ammoInfSingle+".prop_visible=0")
	} else {
		o.sets = append(o.sets, ammoSingleGroup+".prop_visible=0", ammoInfMag+".prop_visible=0", ammoInfReserve+".prop_visible=0")
		for _, l := range ammoReserveDigits {
			o.texts[l] = res
		}
	}
	for _, l := range append(append([]string(nil), ammoSingleDigits...), ammoMagDigits...) {
		o.texts[l] = mag
		o.sets = append(o.sets, fmt.Sprintf("%s.paddingcount=%d", l, len([]rune(mag))))
	}
	return o
}

// glyphCellsOf is every measured numeric display's glyph cells.
func glyphCellsOf(f cornerFlat) CornerGlyphCells {
	out := CornerGlyphCells{}
	for _, k := range f.order {
		n := f.recs[k].Numeric
		if n == nil || !n.Measured || len(n.Glyphs) == 0 {
			continue
		}
		cells := make([][4]float64, len(n.Glyphs))
		for i, g := range n.Glyphs {
			cells[i] = g.Cell
		}
		out[k] = cells
	}
	return out
}

// ammoKey is the cradle case key of a magazine | reserve count (or a single count when res is 0).
func ammoKey(mag, res int) string {
	if res == 0 {
		return fmt.Sprintf("ammo:%d", mag)
	}
	return fmt.Sprintf("ammo:%d:%d", mag, res)
}

// ammoCases solves every count length: magazine and reserve 1 to ammoMaxChars characters, and the
// single count 1 to ammoMaxSingle. Each case lists the rectangles that differ from base and every
// measured numeric display's glyph cells.
func ammoCases(solve cornerSolver, base cornerFlat, cradle map[string]CornerRects, digits map[string]CornerGlyphCells) error {
	eights := func(n int) string { return strings.Repeat("8", n) }
	add := func(key string, o cornerSolve) error {
		f, err := solve(o)
		if err != nil {
			return fmt.Errorf("%s: %w", key, err)
		}
		cradle[key] = rectsDiff(base.rects(), f.rects())
		digits[key] = glyphCellsOf(f)
		return nil
	}
	for m := 1; m <= ammoMaxChars; m++ {
		for r := 1; r <= ammoMaxChars; r++ {
			if err := add(ammoKey(m, r), ammoSolve(eights(m), eights(r))); err != nil {
				return err
			}
		}
	}
	for m := 1; m <= ammoMaxSingle; m++ {
		if err := add(ammoKey(m, 0), ammoSolve(eights(m), "")); err != nil {
			return err
		}
	}
	return nil
}

// cornerDigitBitmaps are the digit sheets the record's numeric displays draw, sorted.
func cornerDigitBitmaps(l CornerLayout) []string {
	seen := map[string]bool{}
	var out []string
	for _, w := range l.Widgets {
		if w.Numeric != nil && w.Numeric.Bitmap != "" && !seen[w.Numeric.Bitmap] {
			seen[w.Numeric.Bitmap] = true
			out = append(out, w.Numeric.Bitmap)
		}
	}
	sort.Strings(out)
	return out
}

// digitGroupsOf names the numeric displays of each count, every instance.
func digitGroupsOf(f cornerFlat) CornerDigitGroups {
	ids := func(locals []string) []string {
		out := []string{}
		for _, l := range locals {
			out = append(out, f.find("@"+l, "")...)
		}
		return out
	}
	return CornerDigitGroups{Single: ids(ammoSingleDigits), Magazine: ids(ammoMagDigits), Reserve: ids(ammoReserveDigits)}
}

// rectsDiff lists the widgets whose rectangle in `other` differs from `base`.
func rectsDiff(base, other map[string][4]float64) CornerRects {
	out := CornerRects{}
	for k, r := range other {
		if b, ok := base[k]; !ok || b != r {
			out[k] = r
		}
	}
	return out
}

func (f cornerFlat) rects() map[string][4]float64 {
	out := make(map[string][4]float64, len(f.recs))
	for k, r := range f.recs {
		out[k] = r.Rect
	}
	return out
}

// abilityCases builds the four grenade/equipment cases from a solve with every slot list filled
// (base) and one with every slot list empty. The solver takes item counts by local id, so both slot
// instances change together; each case takes each slot's subtree from the solve its slot's state
// names. That composition holds only while an empty list moves nothing outside its own slot, which
// is checked: a difference outside the two slot subtrees is an error.
func abilityCases(full, empty cornerFlat) (map[string]CornerRects, error) {
	slots := full.find(cornerSlotLocal, cornerSlotScreen)
	if len(slots) != 2 {
		return nil, fmt.Errorf("want 2 ability slot instances %s [%s], found %d", cornerSlotLocal, cornerSlotScreen, len(slots))
	}
	grenade, equipment := full.subtree(slots[0]), full.subtree(slots[1])
	base, gone := full.rects(), empty.rects()
	for k, r := range gone {
		if !grenade[k] && !equipment[k] && base[k] != r {
			return nil, fmt.Errorf("an empty slot list moves %s outside its slot", k)
		}
	}
	out := map[string]CornerRects{}
	for _, g := range []bool{true, false} {
		for _, e := range []bool{true, false} {
			c := map[string][4]float64{}
			for k, r := range base {
				switch {
				case grenade[k] && !g, equipment[k] && !e:
					c[k] = gone[k]
				default:
					c[k] = r
				}
			}
			out[fmt.Sprintf("g%se%s", bit(g), bit(e))] = rectsDiff(base, c)
		}
	}
	return out, nil
}

func bit(b bool) string {
	if b {
		return "1"
	}
	return "0"
}

// cornerGroupsIndependent fails when a widget appears in both an abilities and a cradle case.
func cornerGroupsIndependent(c CornerCases) error {
	inAbilities := map[string]string{}
	for key, rs := range c.Abilities {
		for id := range rs {
			inAbilities[id] = key
		}
	}
	var both []string
	for key, rs := range c.Cradle {
		for id := range rs {
			if a, ok := inAbilities[id]; ok {
				both = append(both, fmt.Sprintf("%s (abilities %s, cradle %s)", id, a, key))
			}
		}
	}
	if len(both) > 0 {
		sort.Strings(both)
		return fmt.Errorf("widgets in both case groups: %s", strings.Join(both, ", "))
	}
	return nil
}

// firstRect is the rectangle of the first record with the local id.
func (f cornerFlat) firstRect(local string) ([4]float64, bool) {
	ids := f.find(local, "")
	if len(ids) == 0 {
		return [4]float64{}, false
	}
	return f.recs[ids[0]].Rect, true
}

// cornerSolve is one solve's run-time inputs beyond the corner's own pins (cornerSets, which a
// solve with sets of its own must include).
type cornerSolve struct {
	states, sprites, sets []string
	items                 map[string]int
	texts                 map[string]string
}

// cornerSolver solves the corner's tree with the given extra options.
type cornerSolver func(o cornerSolve) (cornerFlat, error)

// buildCornerRecord solves every case and writes the record. frames is the icon atlas's frame
// count; images a bitmap's image count (0 when unknown).
func buildCornerRecord(solve cornerSolver, frames int, images func(bitmap string) int) (CornerLayout, error) {
	full, err := solve(cornerSolve{})
	if err != nil {
		return CornerLayout{}, err
	}
	empty, err := solve(cornerSolve{items: map[string]int{cornerSlotList: 0}})
	if err != nil {
		return CornerLayout{}, err
	}
	abilities, err := abilityCases(full, empty)
	if err != nil {
		return CornerLayout{}, err
	}
	out := CornerLayout{Warp: weaponCornerWarp, Solver: himap.CuiLayoutSolverRevision, Widgets: cornerWidgetsOf(full),
		Cases: CornerCases{Abilities: abilities, Cradle: map[string]CornerRects{}, Icons: map[string]CornerIconBoxes{},
			Digits: map[string]CornerGlyphCells{}},
		DigitGroups: digitGroupsOf(full), Notes: cornerNotes}
	for k, w := range out.Widgets {
		if w.Numeric != nil && images != nil {
			w.Numeric.Images = images(w.Numeric.Bitmap)
			out.Widgets[k] = w
		}
	}
	if err := ammoCases(solve, full, out.Cases.Cradle, out.Cases.Digits); err != nil {
		return CornerLayout{}, err
	}
	for k := 0; k < frames; k++ {
		sprites := make([]string, len(cornerIconQuads))
		for i, q := range cornerIconQuads {
			sprites[i] = fmt.Sprintf("%s=%08x:%d", q, cornerIconFill, k)
		}
		var box CornerIconBoxes
		for _, st := range []struct {
			state string
			into  *[4]float64
		}{{stateSlotActive, &box.Active}, {stateSlotAway, &box.Away}} {
			f, err := solve(cornerSolve{states: []string{st.state}, sprites: sprites})
			if err != nil {
				return CornerLayout{}, fmt.Errorf("icon %d state %s: %w", k, st.state, err)
			}
			r, ok := f.firstRect("@" + cornerIconQuads[0])
			if !ok {
				return CornerLayout{}, fmt.Errorf("icon quad @%s not in the corner", cornerIconQuads[0])
			}
			*st.into = r
		}
		out.Cases.Icons[fmt.Sprint(k)] = box
	}
	if err := cornerGroupsIndependent(out.Cases); err != nil {
		return CornerLayout{}, err
	}
	return out, nil
}

// buildCornerLayout reads `ecab1ddc` with its templates and solves its record on the 3840 x 2160
// canvas, each icon frame at its own size in the fill atlas.
func buildCornerLayout(ix *tagIndex, extract func(uint32) ([]byte, error)) (CornerLayout, error) {
	tree, screens, err := expandCuiTree(weaponCornerScreen, extract)
	if err != nil {
		return CornerLayout{}, err
	}
	frames := 0
	if a, err := atlasOf(ix, cornerIconFill); err == nil {
		frames = len(a.imgs)
	} else {
		return CornerLayout{}, fmt.Errorf("icon atlas %08x: %w", cornerIconFill, err)
	}
	size := func(id uint32, frame int) (float64, float64, bool) {
		if id == cornerIconFill {
			if im, _, _, ok := atlasImageInfo(ix, id, frame); ok {
				return float64(im.W), float64(im.H), true
			}
		}
		w, h, err := bitmapSizeOf(ix, id)
		if err != nil {
			return 0, 0, false
		}
		return float64(w), float64(h), true
	}
	count := func(id uint32) (int, bool) {
		a, err := atlasOf(ix, id)
		if err != nil {
			return 0, false
		}
		return len(a.imgs), true
	}
	images := func(bitmap string) int {
		id, err := strconv.ParseUint(bitmap, 16, 32)
		if err != nil {
			return 0
		}
		n, _ := count(uint32(id))
		return n
	}
	return buildCornerRecord(solveCornerWith(tree, screens, size, count, cornerFonts(ix)), frames, images)
}

// cornerFonts indexes the install's font tags by the typeface string id a CUI text names (the
// face's full name lower-cased, spaces as underscores; the Library's `cui -layout` reader), for a
// text that resizes to its string: the reserve's pickup spacer `@6eef23` sets the reserve group's
// width (Library hud-layout.md 4.5). Faces are read on first use.
func cornerFonts(ix *tagIndex) func(uint32) (*himap.CuiLayoutFont, bool) {
	var byID map[uint32][]byte
	cache := map[uint32]*himap.CuiLayoutFont{}
	return func(face uint32) (*himap.CuiLayoutFont, bool) {
		if byID == nil {
			byID = map[uint32][]byte{}
			for _, r := range ix.byGroup["font"] {
				blob, err := firstResourceBlob(ix, r)
				if err != nil {
					continue
				}
				raw, err := fontFromResource(blob)
				if err != nil {
					continue
				}
				name := himap.CuiFontFaceName(raw)
				if name == "" {
					continue
				}
				key := himap.CuiID(strings.ReplaceAll(strings.ToLower(name), " ", "_"))
				if _, dup := byID[key]; !dup {
					byID[key] = raw
				}
			}
		}
		if f, ok := cache[face]; ok {
			return f, f != nil
		}
		raw, ok := byID[face]
		if !ok {
			cache[face] = nil
			return nil, false
		}
		f, err := himap.ParseCuiLayoutFont(raw)
		if err != nil {
			f = nil
		}
		cache[face] = f
		return f, f != nil
	}
}

// solveCornerWith is the corner's solver over a read tree; count is a bitmap's image count and
// font a typeface's metrics (either nil: unknown).
func solveCornerWith(tree himap.CuiTree, screens map[uint32]himap.CuiScreen, size func(uint32, int) (float64, float64, bool),
	count func(uint32) (int, bool), font func(uint32) (*himap.CuiLayoutFont, bool)) cornerSolver {
	return func(o cornerSolve) (cornerFlat, error) {
		items, texts, sets := o.items, o.texts, o.sets
		if items == nil {
			items = map[string]int{}
		}
		if texts == nil {
			texts = map[string]string{}
		}
		if sets == nil {
			sets = cornerSets
		}
		l, err := himap.SolveCuiLayout(tree, screens, himap.CuiLayoutOptions{CanvasW: 3840, CanvasH: 2160,
			States: o.states, Sets: sets, Sprites: o.sprites, Items: items, Texts: texts, BitmapSize: size, BitmapCount: count, Font: font})
		if err != nil {
			return cornerFlat{}, err
		}
		return flattenLayout(l.Records), nil
	}
}
