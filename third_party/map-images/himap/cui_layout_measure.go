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
package himap

import (
	"encoding/binary"
	"errors"
	"fmt"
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
	// A numeric display with a characterlist draws each character as a frame of its
	// prop_bitmap_reference sprite sheet (the ammo digits: bitm b3bca237, 14 frames of 64x64),
	// spaced by its own `tracking`; its measure is not decoded, so its typeface's glyphs do not
	// apply.
	if b.Type == "fui_numeric_display" {
		chars := ""
		for _, a := range p.Strings {
			if CuiName(a.Name) == "characterlist" {
				chars = a.Value
			}
		}
		if ref, ok := p.TagRef("prop_bitmap_reference"); ok && chars != "" {
			b.SizeNote = fmt.Sprintf("digits drawn from bitm %08x frames (characterlist %q, tracking %g); measure not decoded; authored size used", ref.ID, chars, r("tracking", 0))
			if s, ok := in.Texts[local]; ok {
				b.Taken = append(b.Taken, fmt.Sprintf("text %q (given; not measured)", s))
			}
			return
		}
	}
	s, given := in.Texts[local]
	src := "given"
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
