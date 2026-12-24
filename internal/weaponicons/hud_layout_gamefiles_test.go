// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
//go:build gamefiles

package weaponicons

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// TestCornerLayoutFromGame solves the weapon corner from the real tags for the Library's check case
// (VK78 in hand, its UI sprite index 2: weap 6ea1b051's display info names record 2 of the icon
// sheet; slots at the default one item; Library docs/SOLVED.md "HUD layout") and pins the warped
// boxes at 1920 x 1080 under warp fe55f816 that the Library measured against a game frame.
func TestCornerLayoutFromGame(t *testing.T) {
	r := NewTagReader()
	extract := func(id uint32) ([]byte, error) { return r.Tag(id) }
	rec, err := buildCornerLayout(r.ix, extract)
	if err != nil {
		t.Fatal(err)
	}
	warps, err := readHudWarpsFrom(extract)
	if err != nil {
		t.Fatal(err)
	}
	p := warps[weaponCornerWarp]
	w := himap.CuiWarp{Scale: p.Scale, Center: p.Center, Offset: p.Offset, TessellationX: p.Tess[0], TessellationY: p.Tess[1],
		Descale: p.Descale, Enabled: p.Enabled}.AtAspect(1920.0 / 1080.0)
	box := func(c [4]float64) [4]float64 {
		_, b := w.WarpQuad(c[0]/2, c[1]/2, c[2]/2, c[3]/2, 1920, 1080)
		return b
	}

	tree, screens, err := expandCuiTree(weaponCornerScreen, extract)
	if err != nil {
		t.Fatal(err)
	}
	size := func(id uint32, frame int) (float64, float64, bool) {
		if im, _, _, ok := atlasImageInfo(r.ix, id, frame); ok && id == cornerIconFill {
			return float64(im.W), float64(im.H), true
		}
		bw, bh, err := bitmapSizeOf(r.ix, id)
		return float64(bw), float64(bh), err == nil
	}
	var sprites []string
	for _, q := range cornerIconQuads {
		sprites = append(sprites, fmt.Sprintf("%s=%08x:2", q, cornerIconFill))
	}
	f, err := solveCornerWith(tree, screens, size, nil, nil)(cornerSolve{states: []string{stateSlotActive}, sprites: sprites})
	if err != nil {
		t.Fatal(err)
	}
	at := func(local string) [4]float64 {
		c, ok := f.firstRect(local)
		if !ok {
			t.Fatalf("%s not in the corner", local)
		}
		return box(c)
	}
	near := func(what string, got, want float64) {
		if math.Abs(got-want) > 0.5 {
			t.Errorf("%s = %.1f, want %.1f", what, got, want)
		}
	}
	top := at("@168ced")
	near("top rule x0", top[0], 1546.3)
	near("top rule x1", top[0]+top[2], 1835.3)
	near("top rule y0", top[1], 938.4)
	near("top rule y1", top[1]+top[3], 955.2)
	bottom := at("@0eaffc")
	near("bottom rule x0", bottom[0], 1552.0)
	near("bottom rule x1", bottom[0]+bottom[2], 1843.4)
	icon := at("@18a444")
	near("icon x0", icon[0], 1685.5)
	near("icon x1", icon[0]+icon[2], 1833.2)
	near("icon y0", icon[1], 957.6)
	near("icon y1", icon[1]+icon[3], 1008.8)
	row := at("@fbc7be")
	near("slot row right", row[0]+row[2], 1841.5)

	// The record's icon case for sprite 2 is the same box.
	ic, ok := rec.Cases.Icons["2"]
	if !ok {
		t.Fatal("no icon case 2")
	}
	got := box(ic.Active)
	near("record icon x0", got[0], 1685.5)
	near("record icon x1", got[0]+got[2], 1833.2)
	t.Logf("record: %d widgets, %d abilities cases, %d cradle cases, %d icons", len(rec.Widgets), len(rec.Cases.Abilities), len(rec.Cases.Cradle), len(rec.Cases.Icons))
}

// TestCornerDigitsFromGame solves the record from the real tags and checks the `ammo:2:2` case's
// glyph cells against the Library's VK78 frame (15 | 45 at 1920 x 1080 under warp fe55f816,
// docs/research/hud-layout.md 4.6 and 4.7): each ink edge is the cell point at the digit sheet's
// ink rows and columns (4.4) pushed through the warp. It also solves 15 | 45 and 88 | 88 and
// requires the same cells.
func TestCornerDigitsFromGame(t *testing.T) {
	r := NewTagReader()
	extract := func(id uint32) ([]byte, error) { return r.Tag(id) }
	rec, err := buildCornerLayout(r.ix, extract)
	if err != nil {
		t.Fatal(err)
	}
	warps, err := readHudWarpsFrom(extract)
	if err != nil {
		t.Fatal(err)
	}
	p := warps[weaponCornerWarp]
	w := himap.CuiWarp{Scale: p.Scale, Center: p.Center, Offset: p.Offset, TessellationX: p.Tess[0], TessellationY: p.Tess[1],
		Descale: p.Descale, Enabled: p.Enabled}.AtAspect(1920.0 / 1080.0)
	// at is the warped display point at fractions (fx, fy) of a canvas cell.
	at := func(c [4]float64, fx, fy float64) (float64, float64) {
		return w.WarpPoint((c[0]+fx*c[2])/2, (c[1]+fy*c[3])/2, 1920, 1080)
	}
	near := func(what string, got, want float64) {
		if math.Abs(got-want) > 0.5 {
			t.Errorf("%s = %.2f, want %.1f", what, got, want)
		} else {
			t.Logf("%s = %.2f (reference %.1f)", what, got, want)
		}
	}
	digits, ok := rec.Cases.Digits["ammo:2:2"]
	if !ok {
		t.Fatal("no digits case ammo:2:2")
	}
	cellsOf := func(local string) [][4]float64 {
		for _, id := range rec.DigitGroups.Magazine {
			if rec.Widgets[id].Numeric != nil && rec.Widgets[id].Numeric.Bitmap == "704476dd" && len(digits[id]) > 0 && strings.Contains(rec.Widgets[id].Name, local) {
				return digits[id]
			}
		}
		for _, id := range rec.DigitGroups.Reserve {
			if rec.Widgets[id].Numeric != nil && len(digits[id]) > 0 && strings.Contains(rec.Widgets[id].Name, local) {
				return digits[id]
			}
		}
		t.Fatalf("no cells for %s in ammo:2:2 (groups %+v)", local, rec.DigitGroups)
		return nil
	}
	for id, wd := range rec.Widgets {
		if wd.Numeric != nil {
			t.Logf("%s %s: %+v cells %v", id, wd.Name, *wd.Numeric, digits[id])
		}
	}
	mag, res := cellsOf("@ae9f62"), cellsOf("@dc8486")
	if len(mag) != 2 || len(res) != 2 {
		t.Fatalf("cells: magazine %v reserve %v", mag, res)
	}
	// Ink (digit sheet 704476dd, 4.4): "1" x 22..35, "5" x 18..44, "4" x 16..47, rows 11..51.
	x, _ := at(mag[0], 22.0/64, 11.0/64)
	near(`"15" left`, x, 1577.4)
	x, _ = at(mag[1], 45.0/64, 31.5/64)
	near(`"15" right`, x, 1610.2)
	_, y := at(mag[0], 0.5, 11.0/64)
	near(`"15" top`, y, 965.0)
	_, y = at(mag[0], 0.5, 52.0/64)
	near(`"15" bottom`, y, 986.0)
	x, _ = at(res[0], 16.0/64, 40.0/64)
	near(`"45" left`, x, 1635.3)
	x, _ = at(res[1], 45.0/64, 31.5/64)
	near(`"45" right`, x, 1661.0)
	_, y = at(res[0], 0.5, 11.0/64)
	near(`"45" top`, y, 969.6)
	_, y = at(res[0], 0.5, 52.0/64)
	near(`"45" bottom`, y, 984.8)
	// The divider's center line at y 962.
	div := rec.Widgets
	var dr [4]float64
	found := false
	for id, wd := range div {
		if strings.Contains(wd.Name, "@0958ad") {
			dr = wd.Rect
			if c, ok := rec.Cases.Cradle["ammo:2:2"][id]; ok {
				dr = c
			}
			found = true
			break
		}
	}
	if !found {
		t.Fatal("no divider @0958ad")
	}
	tx, ty := at(dr, 0.5, 0)
	bx, by := at(dr, 0.5, 1)
	near("divider x at y 962", tx+(bx-tx)*(962-ty)/(by-ty), 1622.8)

	// The cells depend on the counts' lengths only.
	tree, screens, err := expandCuiTree(weaponCornerScreen, extract)
	if err != nil {
		t.Fatal(err)
	}
	size := func(id uint32, frame int) (float64, float64, bool) {
		bw, bh, err := bitmapSizeOf(r.ix, id)
		return float64(bw), float64(bh), err == nil
	}
	solve := solveCornerWith(tree, screens, size, nil, cornerFonts(r.ix))
	a, err := solve(ammoSolve("15", "45"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := solve(ammoSolve("88", "88"))
	if err != nil {
		t.Fatal(err)
	}
	if ga, gb := fmt.Sprint(glyphCellsOf(a)), fmt.Sprint(glyphCellsOf(b)); ga != gb || len(glyphCellsOf(a)) == 0 {
		t.Errorf("15|45 and 88|88 cells differ:\n%s\n%s", ga, gb)
	}
	t.Logf("digit bitmaps served: %v; %d cradle cases", cornerDigitBitmaps(rec), len(rec.Cases.Cradle))
}

// TestCornerStowedFromGame solves the two-weapon cases from the real tags with per-instance inputs
// (VK78 sprite 2 on every quad; Library docs/libtool.md "One instance at a time"): A in hand and B
// stowed puts B's fill silhouette `@3c4b57` at 1578.9..1663.9 x 895.8..924.9 at 1920 x 1080 under
// warp fe55f816 with settled opacity 0.825 (0.75 x the cradle's 1.1); B in hand and A stowed puts
// A's at the same box (A and B are overlaid in the layout container `@d359bf`, hud-layout.md 5.3).
// The pickup flash `@30244a` settles hidden at rest (WeaponPickedUp 0, state `@2ec84c`).
func TestCornerStowedFromGame(t *testing.T) {
	r := NewTagReader()
	extract := func(id uint32) ([]byte, error) { return r.Tag(id) }
	warps, err := readHudWarpsFrom(extract)
	if err != nil {
		t.Fatal(err)
	}
	p := warps[weaponCornerWarp]
	w := himap.CuiWarp{Scale: p.Scale, Center: p.Center, Offset: p.Offset, TessellationX: p.Tess[0], TessellationY: p.Tess[1],
		Descale: p.Descale, Enabled: p.Enabled}.AtAspect(1920.0 / 1080.0)
	box := func(c [4]float64) [4]float64 {
		_, b := w.WarpQuad(c[0]/2, c[1]/2, c[2]/2, c[3]/2, 1920, 1080)
		return b
	}
	tree, screens, err := expandCuiTree(weaponCornerScreen, extract)
	if err != nil {
		t.Fatal(err)
	}
	size := func(id uint32, frame int) (float64, float64, bool) {
		if im, _, _, ok := atlasImageInfo(r.ix, id, frame); ok && id == cornerIconFill {
			return float64(im.W), float64(im.H), true
		}
		bw, bh, err := bitmapSizeOf(r.ix, id)
		return float64(bw), float64(bh), err == nil
	}
	slots := cornerSlotInstances(tree)
	if len(slots) != 3 {
		t.Fatalf("slot instances = %v", slots)
	}
	t.Logf("slot instances: %v", slots)
	var sprites []string
	for _, q := range cornerIconQuads {
		sprites = append(sprites, fmt.Sprintf("%s=%08x:2", q, cornerIconFill))
	}
	solve := solveCornerWith(tree, screens, size, nil, cornerFonts(r.ix))
	fillOf := func(f cornerFlat, inst string) ([4]float64, float64) {
		for _, k := range f.order {
			if rc := f.recs[k]; rc.Instance == inst && rc.Local == "@"+slotFill {
				return box(rc.Rect), rc.SettledOpacity
			}
		}
		t.Fatalf("no fill quad in instance %s", inst)
		return [4]float64{}, 0
	}
	near := func(what string, got, want float64) {
		if math.Abs(got-want) > 0.5 {
			t.Errorf("%s = %.2f, want %.1f", what, got, want)
		} else {
			t.Logf("%s = %.2f (reference %.1f)", what, got, want)
		}
	}
	ab, err := solve(cornerSolve{states: slotSolves()["a+b"].states, sprites: sprites})
	if err != nil {
		t.Fatal(err)
	}
	b, op := fillOf(ab, slots["b"])
	near("B stowed x0", b[0], 1578.9)
	near("B stowed x1", b[0]+b[2], 1663.9)
	near("B stowed y0", b[1], 895.8)
	near("B stowed y1", b[1]+b[3], 924.9)
	if math.Abs(op-0.825) > 1e-6 {
		t.Errorf("B stowed settled opacity = %v, want 0.825", op)
	}
	ba, err := solve(cornerSolve{states: slotSolves()["b+a"].states, sprites: sprites})
	if err != nil {
		t.Fatal(err)
	}
	a, opA := fillOf(ba, slots["a"])
	for i, n := range []string{"x0", "y0", "w", "h"} {
		near("A stowed "+n, a[i], b[i])
	}
	if math.Abs(opA-0.825) > 1e-6 {
		t.Errorf("A stowed settled opacity = %v, want 0.825", opA)
	}
	for _, k := range ab.order {
		if rc := ab.recs[k]; rc.Local == "@30244a" && rc.SettledOpacity != 0 {
			t.Errorf("pickup flash %s settles at %v at rest, want 0", k, rc.SettledOpacity)
		}
	}
}

// TestCornerLayoutSample builds the real record with its strings and writes its `layout` block
// (layout numbers, ids and the screens' own element values: no art) to web/test-output/, the source
// of the page's test fixture web/src/features/match-replay/model/weaponCornerLayout.sample.json.
func TestCornerLayoutSample(t *testing.T) {
	r := NewTagReader()
	extract := func(id uint32) ([]byte, error) { return r.Tag(id) }
	rec, err := buildCornerLayout(r.ix, extract)
	if err != nil {
		t.Fatal(err)
	}
	var rs ReticleScreens
	tree, screens, err := expandCuiTree(weaponCornerScreen, extract)
	if err != nil {
		t.Fatal(err)
	}
	spec, err := reticleSpecOfTree(tree, screens, extract)
	if err != nil {
		t.Fatal(err)
	}
	rs.addStringLists(spec)
	if err := rs.readReticleStrings(context.Background(), r.ix, []ReticleSpecPart{rec.Spec}); err != nil {
		t.Fatal(err)
	}
	for _, n := range rec.Spec.Nodes {
		if id := n.T["prop_text_id"]; id != "" && rs.Strings[id] != "" {
			if rec.Strings == nil {
				rec.Strings = map[string]string{}
			}
			rec.Strings[id] = rs.Strings[id]
		}
	}
	for k, w := range rec.Widgets {
		if w.Node == "" {
			t.Errorf("widget %s (%s) has no node", k, w.Name)
		}
	}
	blob, err := json.Marshal(map[string]any{"layout": map[string]CornerLayout{weaponCornerKey: rec}})
	if err != nil {
		t.Fatal(err)
	}
	blob = append(blob, '\n')
	// Written under the gitignored test output folder, never into the source tree: a run that leaves a
	// tracked file changed dirties the checkout. Copy it over the fixture by hand after review.
	dir := filepath.Join("..", "..", "web", "test-output")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(dir, "weaponCornerLayout.sample.json")
	if err := os.WriteFile(out, blob, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("sample: %d bytes, %d widgets, %d nodes, %d binds, %d bindings, %d strings", len(blob), len(rec.Widgets), len(rec.Spec.Nodes), len(rec.Spec.Binds), len(rec.Bindings), len(rec.Strings))
}
