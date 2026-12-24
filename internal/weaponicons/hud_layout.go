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
}

// CornerLayout is the weapon corner's record (CornerLayout in the page model).
type CornerLayout struct {
	Warp    string                  `json:"warp"`
	Solver  string                  `json:"solver"`
	Widgets map[string]CornerWidget `json:"widgets"`
	Cases   CornerCases             `json:"cases"`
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
			w.Bound = append(w.Bound, fmt.Sprintf("%s <- %s (taken as %v)", b.Prop, b.Source, b.TakenAs))
		}
		for _, t := range r.TakenAs {
			w.Bound = append(w.Bound, "taken as: "+t)
		}
		if r.Type == "fui_numeric_display" {
			// The numeric display's measure (Library hud-layout.md section 4) is not in this solver
			// revision: the rectangle is the widget's authored box until it is.
			w.Bound = append(w.Bound, "rect: authored box (numeric display measure not in this solver revision)")
		}
		if r.Local == "@f3ade2" {
			w.Bound = append(w.Bound, "prop_padding_top pinned 0 (INFERRED: decision maker @913f68 holds while a weapon is shown)")
		}
		out[k] = w
	}
	return out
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

// cornerSolver solves the corner's tree with the given extra options.
type cornerSolver func(states, sprites []string, items map[string]int) (cornerFlat, error)

// buildCornerRecord solves every case and writes the record. frames is the icon atlas's frame count.
func buildCornerRecord(solve cornerSolver, frames int) (CornerLayout, error) {
	full, err := solve(nil, nil, nil)
	if err != nil {
		return CornerLayout{}, err
	}
	empty, err := solve(nil, nil, map[string]int{cornerSlotList: 0})
	if err != nil {
		return CornerLayout{}, err
	}
	abilities, err := abilityCases(full, empty)
	if err != nil {
		return CornerLayout{}, err
	}
	out := CornerLayout{Warp: weaponCornerWarp, Solver: himap.CuiLayoutSolverRevision, Widgets: cornerWidgetsOf(full),
		Cases: CornerCases{Abilities: abilities, Cradle: map[string]CornerRects{}, Icons: map[string]CornerIconBoxes{}}}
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
			f, err := solve([]string{st.state}, sprites, nil)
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
	return buildCornerRecord(solveCornerWith(tree, screens, size), frames)
}

// solveCornerWith is the corner's solver over a read tree.
func solveCornerWith(tree himap.CuiTree, screens map[uint32]himap.CuiScreen, size func(uint32, int) (float64, float64, bool)) cornerSolver {
	return func(states, sprites []string, items map[string]int) (cornerFlat, error) {
		if items == nil {
			items = map[string]int{}
		}
		l, err := himap.SolveCuiLayout(tree, screens, himap.CuiLayoutOptions{CanvasW: 3840, CanvasH: 2160,
			States: states, Sets: cornerSets, Sprites: sprites, Items: items, Texts: map[string]string{}, BitmapSize: size})
		if err != nil {
			return cornerFlat{}, err
		}
		return flattenLayout(l.Records), nil
	}
}
