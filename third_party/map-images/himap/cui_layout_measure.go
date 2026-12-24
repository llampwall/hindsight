// LOCAL-CHANGE (infinite-theater-3d): carried from the Library's mapextractor/internal/himap by
// tools/sync-library-himap.mjs at CuiLayoutSolverRevision (see third_party/README.md); do not edit.
// Package himap — cui_layout_measure.go: a text widget's size from its string and font, for the
// CUI layout solver (cui_layout.go; docs/research/hud-layout.md). The rule, read from the
// executable (installed build):
//
//   - The text widget binder (0x1415280b0) puts typeface at +0x1f68, prop_text_id +0x718,
//     prop_text_font_size +0x1f84, prop_text_font_weight +0x1fa4, prop_text_tracking_horizontal
//     +0x30d8, prop_text_leading_vertical +0x30f4, prop_text_horizontal_alignment +0x27d4,
//     prop_text_vertical_alignment +0x27f0. ResizeToTextWidth / ResizeToTextHeight
//     (prop_text_resize_to_width / _height) are bytes +0x311b / +0x311c (getters 0x141525bd0 /
//     0x141525bb0). The text widget keeps the base measure (vtable +0x150 = 0x141521a80): it is
//     sized by writing its own width and height.
//   - The text update (0x141529900) lays the string out in the text engine (a virtual call on the
//     widget's text layout object, with the string at +0xf34, the tracking from +0x30d8, the
//     leading, and the resize bytes; with resize-to-width set the horizontal alignment passed is
//     0). It then reads the laid-out text's bounds (0x141484b80 -> 0x1414ab550, the bounds rect
//     at +0x78 of the layout block; size at rect +0x10): width to +0x27c0, height to +0x27c4, and
//     when ResizeToTextWidth is set and the widget's width differs, sets the width to it
//     (0x14151b330); likewise the height (0x14151b2c0) under ResizeToTextHeight (0x141529fe0).
//   - So a resized text's box is the text engine's bounds of its string. How the engine sums a
//     line (glyph advances, the tracking unit, whether the last glyph's advance or its ink ends
//     the line, kerning) is not traced here: the solver takes the TrueType advances of the face
//     the typeface names (hmtx), the tracking as thousandths of an em between glyphs, the last
//     glyph's advance as the end, and the line height as ascender - descender (ascender only
//     without prop_text_include_descender), all INFERRED.
//
// The face's metrics come from the caller (CuiLayoutOptions.Font); ParseCuiLayoutFont reads them
// from the TrueType/OpenType bytes a `font` tag holds.
//
// A numeric display (`fui_numeric_display`, the ammo digits) is not sized by its typeface: it
// draws each character as an image of its sprite sheet and writes its own width and height from
// those images (cuiLayoutNumericMeasure; docs/research/hud-layout.md section 4).
package himap

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"strings"
	"unicode/utf16"
)

// CuiLayoutFont is the glyph metrics the text measure needs from one face.
type CuiLayoutFont struct {
	Name                string // the face's full name (sfnt name 4)
	Tag                 uint32 // the font tag it came from (set by the caller)
	UnitsPerEm          float64
	Ascender, Descender float64          // hhea, font units (descender negative)
	Advance             map[rune]float64 // font units
	Kern                map[[2]rune]float64
	MissingAdvance      float64 // advance of glyph 0
}

// cuiIsLayoutText reports whether a type is laid out as text (the text widget and the numeric
// display).
func cuiIsLayoutText(typ string) bool {
	return typ == "fui_text_widget" || typ == "fui_numeric_display"
}

// cuiLayoutTextWidth is the width of s in a face at a size (canvas units), tracking in
// thousandths of an em between glyphs (INFERRED unit and placement), kerning pairs from the
// face's kern table.
func cuiLayoutTextWidth(f *CuiLayoutFont, s string, size, tracking float64) (float64, []rune) {
	var w float64
	var missing []rune
	rs := []rune(s)
	for i, r := range rs {
		a, ok := f.Advance[r]
		if !ok {
			a = f.MissingAdvance
			missing = append(missing, r)
		}
		w += a
		if i+1 < len(rs) {
			w += f.Kern[[2]rune{r, rs[i+1]}]
		}
	}
	w = w * size / f.UnitsPerEm
	if len(rs) > 1 {
		w += float64(len(rs)-1) * tracking / 1000 * size
	}
	return w, missing
}

// cuiLayoutTextHeight is one line's height (canvas units).
func cuiLayoutTextHeight(f *CuiLayoutFont, size float64, descender bool) float64 {
	h := f.Ascender
	if descender {
		h -= f.Descender
	}
	return h * size / f.UnitsPerEm
}

// cuiLayoutTextMeasure sizes a text element that resizes to its text from its string and face.
func cuiLayoutTextMeasure(b *cuiLayoutBox, local string, p CuiProperties, in cuiLayoutInputs) {
	r := func(prop string, def float64) float64 { return cuiLayoutReal(p, prop, def) }
	resizeW, resizeH := r("prop_text_resize_to_width", 0) != 0, r("prop_text_resize_to_height", 0) != 0
	if !resizeW && !resizeH {
		return
	}
	s, given := in.Texts[local]
	src := "given"
	authored := false
	for _, a := range p.Strings {
		if CuiName(a.Name) == "prop_ascii_text" && a.Value != "" {
			authored = true
		}
	}
	if !given && authored && cuiLayoutBoundProp(b, "prop_number_value") {
		// A text showing a bound number whose authored string is the editor's placeholder (the
		// weapon corner's "+N" pickup spacer @6eef23, "100", whose width sets the reserve
		// group's): its resting value is taken as one digit (INFERRED,
		// docs/research/hud-layout.md 4.5), not the placeholder. A bound number with no
		// authored string keeps its authored size, as before.
		s, given = "0", true
		src = "prop_number_value bound at run time, INFERRED one digit at rest; give -text"
		if b.BoundTaken == nil {
			b.BoundTaken = map[string]cuiLayoutTaken{}
		}
		b.BoundTaken["prop_number_value"] = cuiLayoutTaken{Value: s, Note: fmt.Sprintf("INFERRED resting value (one digit); override with -text=%s=<text>", local)}
	}
	if !given {
		for _, a := range p.Strings {
			if CuiName(a.Name) == "prop_ascii_text" {
				s, given, src = a.Value, true, "authored prop_ascii_text; the shown text is bound at run time"
			}
		}
	}
	if !given {
		b.SizeNote = "text sized to its glyphs in game; string bound at run time, not given (-text); authored size used"
		return
	}
	var face uint32
	for _, v := range p.StringIDs {
		if CuiName(v.Name) == "typeface" {
			face = v.Value
		}
	}
	size, okSize := 0.0, false
	if v, ok := p.Real("prop_text_font_size"); ok {
		size, okSize = float64(v), true
	} else if v, ok := p.Long("prop_text_font_size"); ok {
		size, okSize = float64(v), true
	}
	b.Taken = append(b.Taken, fmt.Sprintf("text %q (%s)", s, src))
	if face == 0 || !okSize || in.Font == nil {
		b.SizeNote = "text sized to its glyphs in game; no typeface or font size in the tags; authored size used"
		return
	}
	f, ok := in.Font(face)
	if !ok {
		b.SizeNote = fmt.Sprintf("text sized to its glyphs in game; typeface %s has no font tag; authored size used", CuiName(face))
		return
	}
	tracking := r("prop_text_tracking_horizontal", 0)
	w, missing := cuiLayoutTextWidth(f, s, size, tracking)
	h := cuiLayoutTextHeight(f, size, r("prop_text_include_descender", 0) != 0)
	note := fmt.Sprintf("text %q in %s (font %08x) size %g tracking %g:", s, f.Name, f.Tag, size, tracking)
	if resizeW {
		b.W = w
		note += fmt.Sprintf(" width %.1f (advances)", w)
	}
	if resizeH {
		b.H = h
		note += fmt.Sprintf(" height %.1f (line)", h)
	}
	if len(missing) > 0 {
		note += fmt.Sprintf("; no glyph for %q (glyph 0's advance used)", string(missing))
	}
	b.SizeNote = note
}

// cuiLayoutBoundProp reports whether a binding drives prop on b.
func cuiLayoutBoundProp(b *cuiLayoutBox, prop string) bool {
	for _, s := range b.Bound {
		if p, _, _ := strings.Cut(s, " <- "); p == prop {
			return true
		}
	}
	return false
}

// CuiLayoutNumeric is a numeric display's measure (docs/research/hud-layout.md section 4).
type CuiLayoutNumeric struct {
	// Text is the string drawn; TextFrom says where it came from (given with -text, or the
	// authored asciitext while the shown text is bound at run time).
	Text     string `json:"text"`
	TextFrom string `json:"textFrom"`
	// Characters is the CharacterList a character's image index is looked up in; Bitmap the
	// sprite sheet (prop_bitmap_reference, bitm GlobalID) whose image at that index is drawn.
	Characters string `json:"characters"`
	Bitmap     string `json:"bitmap,omitempty"`
	// Tracking is added between glyphs and Padding before the first, both as they are (layout
	// units, not scaled).
	Tracking float64 `json:"tracking"`
	Padding  float64 `json:"padding"`
	// PaddingCount, PaddingCharacter and PaddingOpacity make the leading padding glyphs:
	// PaddingCount - len(Text) copies of PaddingCharacter at PaddingOpacity.
	PaddingCount     int     `json:"paddingCount"`
	PaddingCharacter string  `json:"paddingCharacter"`
	PaddingOpacity   float64 `json:"paddingOpacity"`
	// Scale is the widget's ScaleX, ScaleY as the measure takes them; K the bitmap pixel to
	// layout unit factor (1 on the HUD).
	Scale [2]float64 `json:"scale"`
	K     float64    `json:"k"`
	// GlyphsTakeScale is set when the glyph cells on the canvas take the widget's transform, its
	// scale included (so the scale enters twice; INFERRED, -set=<local>.glyphs_take_scale=0).
	GlyphsTakeScale bool `json:"glyphsTakeScale"`
	// Measured is set when the rule sized the widget; when it is not (no text, no bitmap) the
	// widget keeps its authored size and Size is that.
	Measured bool `json:"measured"`
	// Size is the width and height the widget writes, in its own layout units.
	Size [2]float64 `json:"size"`
	// Rect is the widget's resulting rectangle on the canvas: x, y, width, height.
	Rect [4]float64 `json:"rect"`
	// Glyphs are the quads in drawing order, padding glyphs first.
	Glyphs []CuiLayoutGlyph `json:"glyphs,omitempty"`
}

// CuiLayoutGlyph is one character a numeric display places.
type CuiLayoutGlyph struct {
	// Char is the character; Image its index in the CharacterList, the bitmap image drawn (-1:
	// not in the list, or not below the bitmap's image count: no quad, a zero cell).
	Char  string `json:"char"`
	Image int    `json:"image"`
	// Padding marks a leading padding glyph; Opacity is PaddingOpacity for one, else 1.
	Padding bool    `json:"padding,omitempty"`
	Opacity float64 `json:"opacity"`
	// Local is the cell in the widget's own space (top-aligned at y 0); Cell the same on the
	// canvas: x, y, width, height. The cell is the whole bitmap image: the ink lies inside it.
	Local [4]float64 `json:"local"`
	Cell  [4]float64 `json:"cell"`
}

// cuiLayoutNumericMeasure sizes a numeric display from its glyphs (`fui_numeric_display`, class
// NumericDisplay, vtable 0x14384a410; the rebuild 0x141578aa0, per glyph 0x141578850;
// docs/research/hud-layout.md 4.3). The widget writes its own width and height on every rebuild,
// whatever prop_text_resize_to_width/height say; the font size, text tracking and alignment are
// not read. With text t, CharacterList C, padding character c0 ("0" by default), PaddingCount N,
// PaddingOpacity a0, Tracking T, Padding P, the widget's ScaleX/ScaleY and K (1 on the HUD):
//
//   - an empty text or a missing bitmap stops the rebuild: the widget keeps its size;
//   - pen = (P, 0), W = 0, H = 0; padding glyphs first (when c0 is not empty: N - len(t) copies of
//     c0 at opacity a0), then each character of t (at most 32) at opacity 1;
//   - a character's image i is its first index in C (33 characters searched); when i is -1 or
//     not below the bitmap's image count there is no quad and its size is 0 x 0; otherwise its
//     cell is image i's width x ScaleX x K by height x ScaleY x K, top-left at the pen (the
//     per-player text scale remap 0x141444bd0 is identity at the default setting);
//   - W += cell width + T; pen.x = W; H = max(H, cell height);
//   - when W > 0, W = W - T + P. Width = W, height = H.
func cuiLayoutNumericMeasure(b *cuiLayoutBox, local string, p CuiProperties, in cuiLayoutInputs) {
	r := func(prop string, def float64) float64 { return cuiLayoutReal(p, prop, def) }
	str := func(prop, def string) string {
		for _, a := range p.Strings {
			if CuiName(a.Name) == prop {
				return a.Value
			}
		}
		return def
	}
	n := &CuiLayoutNumeric{
		Characters: str("characterlist", "0123456789."), PaddingCharacter: str("paddingcharacter", "0"),
		Tracking: r("tracking", 0), Padding: r("padding", 0), PaddingCount: int(r("paddingcount", 0)),
		PaddingOpacity: r("paddingopacity", 1), Scale: [2]float64{b.ScaleX, b.ScaleY}, K: 1,
		GlyphsTakeScale: r("glyphs_take_scale", 1) != 0, Size: [2]float64{b.W, b.H},
	}
	b.Numeric = n
	text, given := in.Texts[local]
	n.TextFrom = "given"
	if !given {
		text = str("asciitext", "")
		n.TextFrom = "authored asciitext"
		if cuiLayoutBoundProp(b, "asciitext") {
			n.TextFrom += " (the shown text is bound at run time; give -text)"
		}
	}
	n.Text = text
	if cuiLayoutBoundProp(b, "asciitext") {
		if b.BoundTaken == nil {
			b.BoundTaken = map[string]cuiLayoutTaken{}
		}
		b.BoundTaken["asciitext"] = cuiLayoutTaken{Value: text, Note: n.TextFrom}
	}
	b.Taken = append(b.Taken, fmt.Sprintf("text %q (%s)", text, n.TextFrom))
	ref, okRef := p.TagRef("prop_bitmap_reference")
	if okRef {
		n.Bitmap = fmt.Sprintf("%08x", ref.ID)
	}
	if text == "" {
		b.SizeNote = "numeric display: no text, so no rebuild; authored size used"
		return
	}
	if !okRef || ref.ID == 0 || ref.ID == 0xffffffff || in.BitmapSize == nil {
		b.SizeNote = "numeric display: no bitmap, so no rebuild; authored size used"
		return
	}
	count, okCount := -1, false
	if in.BitmapCount != nil {
		count, okCount = in.BitmapCount(ref.ID)
	}
	list := []rune(n.Characters)
	if len(list) > 33 {
		list = list[:33]
	}
	sx, sy, k := n.Scale[0], n.Scale[1], n.K
	var w, h float64
	pen := n.Padding
	place := func(ch rune, pad bool, opacity float64) {
		g := CuiLayoutGlyph{Char: string(ch), Image: -1, Padding: pad, Opacity: opacity}
		for i, c := range list {
			if c == ch {
				g.Image = i
				break
			}
		}
		var cw, chh float64
		if g.Image >= 0 && (!okCount || g.Image < count) {
			if iw, ih, ok := in.BitmapSize(ref.ID, g.Image); ok {
				cw, chh = iw*sx*k, ih*sy*k
			} else {
				g.Image = -1
			}
		} else {
			g.Image = -1
		}
		g.Local = [4]float64{pen, 0, cw, chh}
		n.Glyphs = append(n.Glyphs, g)
		w += cw + n.Tracking
		pen = w
		h = math.Max(h, chh)
	}
	rs := []rune(text)
	if len(rs) > 32 {
		rs = rs[:32]
	}
	if c0 := []rune(n.PaddingCharacter); len(c0) > 0 {
		for i := 0; i < n.PaddingCount-len(rs); i++ {
			place(c0[0], true, n.PaddingOpacity)
		}
	}
	for _, ch := range rs {
		place(ch, false, 1)
	}
	if w > 0 {
		w = w - n.Tracking + n.Padding
	}
	b.W, b.H = w, h
	n.Size, n.Measured = [2]float64{w, h}, true
	cell := ""
	if len(n.Glyphs) > 0 {
		cell = fmt.Sprintf(", first cell %gx%g", n.Glyphs[0].Local[2], n.Glyphs[0].Local[3])
	}
	b.SizeNote = fmt.Sprintf("numeric %q: %d glyphs from bitm %s (characterlist %q, scale %g,%g, K %g%s), tracking %g, padding %g: width %g height %g",
		text, len(n.Glyphs), n.Bitmap, n.Characters, sx, sy, k, cell, n.Tracking, n.Padding, w, h)
}

// cuiSfntTables maps a TrueType/OpenType file's table tags to their bytes.
func cuiSfntTables(b []byte) (map[string][]byte, error) {
	if len(b) < 12 {
		return nil, errors.New("short sfnt")
	}
	n := int(binary.BigEndian.Uint16(b[4:]))
	if 12+16*n > len(b) {
		return nil, errors.New("short sfnt table directory")
	}
	out := map[string][]byte{}
	for i := 0; i < n; i++ {
		e := b[12+16*i:]
		off, ln := binary.BigEndian.Uint32(e[8:]), binary.BigEndian.Uint32(e[12:])
		if uint64(off)+uint64(ln) > uint64(len(b)) {
			continue
		}
		out[string(e[:4])] = b[off : off+ln]
	}
	return out, nil
}

// CuiFontFaceName returns a TrueType/OpenType face's full name (name id 4), Windows Unicode or
// Mac Roman ("" when it has none). A CUI text's typeface string id is this name lower-cased with
// spaces as underscores ("Industry Book" -> industry_book, docs/research/hud-fonts.md).
func CuiFontFaceName(b []byte) string {
	t, err := cuiSfntTables(b)
	if err != nil {
		return ""
	}
	nm := t["name"]
	if len(nm) < 6 {
		return ""
	}
	count, store := int(binary.BigEndian.Uint16(nm[2:])), int(binary.BigEndian.Uint16(nm[4:]))
	var mac string
	for i := 0; i < count && 6+12*i+12 <= len(nm); i++ {
		e := nm[6+12*i:]
		plat, id := binary.BigEndian.Uint16(e), binary.BigEndian.Uint16(e[6:])
		ln, off := int(binary.BigEndian.Uint16(e[8:])), int(binary.BigEndian.Uint16(e[10:]))
		if id != 4 || store+off+ln > len(nm) {
			continue
		}
		s := nm[store+off : store+off+ln]
		switch plat {
		case 0, 3:
			u := make([]uint16, len(s)/2)
			for k := range u {
				u[k] = binary.BigEndian.Uint16(s[2*k:])
			}
			return string(utf16.Decode(u))
		case 1:
			mac = string(s)
		}
	}
	return mac
}

// ParseCuiLayoutFont reads the metrics the text measure needs from a TrueType/OpenType face:
// head unitsPerEm, hhea ascender, descender and numberOfHMetrics, hmtx advances, the cmap
// (format 4 or 12, Unicode) and the kern table's format 0 pairs (a GPOS kerning feature is not
// read). Tag is left 0 for the caller to set.
func ParseCuiLayoutFont(b []byte) (*CuiLayoutFont, error) {
	t, err := cuiSfntTables(b)
	if err != nil {
		return nil, err
	}
	head, hhea, hmtx, cmap := t["head"], t["hhea"], t["hmtx"], t["cmap"]
	if len(head) < 54 || len(hhea) < 36 || cmap == nil {
		return nil, errors.New("sfnt lacks head, hhea or cmap")
	}
	f := &CuiLayoutFont{Name: CuiFontFaceName(b), Advance: map[rune]float64{}, Kern: map[[2]rune]float64{}}
	f.UnitsPerEm = float64(binary.BigEndian.Uint16(head[18:]))
	f.Ascender = float64(int16(binary.BigEndian.Uint16(hhea[4:])))
	f.Descender = float64(int16(binary.BigEndian.Uint16(hhea[6:])))
	nh := int(binary.BigEndian.Uint16(hhea[34:]))
	adv := func(g int) float64 {
		if nh == 0 || len(hmtx) < 4*nh {
			return 0
		}
		if g >= nh {
			g = nh - 1
		}
		return float64(binary.BigEndian.Uint16(hmtx[4*g:]))
	}
	f.MissingAdvance = adv(0)
	glyphOf := cuiSfntCmap(cmap)
	if glyphOf == nil {
		return nil, errors.New("sfnt has no Unicode cmap (format 4 or 12)")
	}
	byGlyph := map[int][]rune{}
	for r, g := range glyphOf {
		f.Advance[r] = adv(g)
		byGlyph[g] = append(byGlyph[g], r)
	}
	if k := t["kern"]; len(k) >= 4 && binary.BigEndian.Uint16(k) == 0 {
		at := 4
		for s, n := 0, int(binary.BigEndian.Uint16(k[2:])); s < n && at+6 <= len(k); s++ {
			ln, cov := int(binary.BigEndian.Uint16(k[at+2:])), binary.BigEndian.Uint16(k[at+4:])
			if cov>>8 == 0 && cov&1 == 1 && at+14 <= len(k) {
				np := int(binary.BigEndian.Uint16(k[at+6:]))
				for i := 0; i < np && at+14+6*i+6 <= len(k); i++ {
					e := k[at+14+6*i:]
					l, r := int(binary.BigEndian.Uint16(e)), int(binary.BigEndian.Uint16(e[2:]))
					v := float64(int16(binary.BigEndian.Uint16(e[4:])))
					for _, a := range byGlyph[l] {
						for _, c := range byGlyph[r] {
							f.Kern[[2]rune{a, c}] = v
						}
					}
				}
			}
			at += ln
		}
	}
	return f, nil
}

// cuiSfntCmap maps code points to glyph ids from a Unicode subtable (format 12 preferred, then 4).
func cuiSfntCmap(c []byte) map[rune]int {
	if len(c) < 4 {
		return nil
	}
	n := int(binary.BigEndian.Uint16(c[2:]))
	var f4, f12 []byte
	for i := 0; i < n && 4+8*i+8 <= len(c); i++ {
		e := c[4+8*i:]
		plat, enc := binary.BigEndian.Uint16(e), binary.BigEndian.Uint16(e[2:])
		off := int(binary.BigEndian.Uint32(e[4:]))
		if off+4 > len(c) || !(plat == 0 || plat == 3 && (enc == 1 || enc == 10)) {
			continue
		}
		switch binary.BigEndian.Uint16(c[off:]) {
		case 4:
			f4 = c[off:]
		case 12:
			f12 = c[off:]
		}
	}
	out := map[rune]int{}
	switch {
	case len(f12) >= 16:
		groups := int(binary.BigEndian.Uint32(f12[12:]))
		for i := 0; i < groups && 16+12*i+12 <= len(f12); i++ {
			e := f12[16+12*i:]
			start, end, g := binary.BigEndian.Uint32(e), binary.BigEndian.Uint32(e[4:]), binary.BigEndian.Uint32(e[8:])
			for r := start; r <= end && r-start < 0x10000; r++ {
				out[rune(r)] = int(g + r - start)
			}
		}
	case len(f4) >= 14:
		seg := int(binary.BigEndian.Uint16(f4[6:])) / 2
		ends, starts := 14, 16+2*seg
		deltas, ranges := starts+2*seg, starts+4*seg
		if ranges+2*seg > len(f4) {
			return nil
		}
		for s := 0; s < seg; s++ {
			end := int(binary.BigEndian.Uint16(f4[ends+2*s:]))
			start := int(binary.BigEndian.Uint16(f4[starts+2*s:]))
			delta := int(binary.BigEndian.Uint16(f4[deltas+2*s:]))
			ro := int(binary.BigEndian.Uint16(f4[ranges+2*s:]))
			for r := start; r <= end && r != 0xffff; r++ {
				g := 0
				if ro == 0 {
					g = (r + delta) & 0xffff
				} else {
					at := ranges + 2*s + ro + 2*(r-start)
					if at+2 > len(f4) {
						continue
					}
					if g = int(binary.BigEndian.Uint16(f4[at:])); g != 0 {
						g = (g + delta) & 0xffff
					}
				}
				if g != 0 {
					out[rune(r)] = g
				}
			}
		}
	default:
		return nil
	}
	return out
}
