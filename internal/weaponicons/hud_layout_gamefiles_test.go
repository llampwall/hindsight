// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
//go:build gamefiles

package weaponicons

import (
	"fmt"
	"math"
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
	f, err := solveCornerWith(tree, screens, size)([]string{stateSlotActive}, sprites, nil)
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
