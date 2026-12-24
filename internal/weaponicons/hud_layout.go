// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

// hud_layout.go — the first-person HUD's weapon corner (CUI screen `ecab1ddc`) laid out by the
// Library's CUI layout solver (third_party/map-images/himap/cui_layout.go, carried at
// himap.CuiLayoutSolverRevision) into reticle-screens.json's `layout` block, in the shape the
// viewer's weaponCornerLayout.ts parses (parseCornerLayout). Rectangles are on the 3840 x 2160 HUD
// canvas, y down, not warped; the page warps them through `warp` (the HUD root `e23fce0c` hosts the
// corner under `fe55f816`, Library docs/SOLVED.md "HUD layout").

import (
	"encoding/json"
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
	// stateDActive is the cradle's own state `@2d003d` (`869eb7e0`, group `#9bb6562e` on SlotD's
	// IsWeaponSlotActive): A and B roots to opacity 0, D to 1. Its prefix is the cradle instance
	// in `ecab1ddc` (Library docs/research/hud-layout.md 5.3, 5.9).
	stateDActive    = "83b260/2d003d"
	slotFill        = "3c4b57"
	slotEmptyHidden = "2b62e3.prop_visible=0"
)

// cornerRestStates are the states that hold at rest in every case: WeaponPickedUp (`#495a1334`)
// is 0 at rest (Library hud-layout.md 5.5), which enters `@2ec84c` (`f79ae875`, the state on
// WeaponPickedUp with conversion 1: `@30244a` opacity 0, `@f3ade2` opacity 1). So the pickup
// flash is hidden at rest from the tag's own state; its counterpart `@ef508d` plays the flash.
var cornerRestStates = []string{"2ec84c"}

// cornerSlotHosts are the cradle's three weapon slots by the ids its bindings target
// (`869eb7e0`: SwapSlotA -> @25c289, SwapSlotB -> @d2bd2d, SlotD -> @23a9da; Library
// hud-layout.md 5.3). Regular weapons fill A then B in inventory order; D holds a support or
// objective weapon.
var cornerSlotHosts = map[string]string{"a": "25c289", "b": "d2bd2d", "d": "23a9da"}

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
	// Settled is the solver's settled opacity at rest (own times every ancestor's, 0 under a
	// hidden element, not clamped); Hidden is set when it is 0 (the game does not draw it at rest).
	Settled float64 `json:"settled"`
	Hidden  bool    `json:"hidden,omitempty"`
	// Instance is the hosted instance the record belongs to (the solver's composed root id).
	Instance string      `json:"instance,omitempty"`
	Text     *CornerText `json:"text,omitempty"`
	// Numeric is a numeric display's drawing inputs.
	Numeric *CornerNumeric `json:"numeric,omitempty"`
	// Bound lists what a binding drives at run time and what the solver took for it, and any value
	// taken without one ("taken as: ...").
	Bound []string `json:"bound,omitempty"`
	// Parent is the parent record's id (running opacity and tint multiply down it).
	Parent string `json:"parent,omitempty"`
	// Node joins this record (one hosted instance) to its draw attributes: the id of its element in
	// the layout's Spec (`<screen>:<local id>`, as cuiSpecOf names it; an instance whose values
	// differ from the first instance's gets `<screen>:<local id>/<record id>`).
	Node string `json:"node,omitempty"`
	// Bitmap is what the solver read a quad to draw (bitmap, sprite frame, or the binding that sets
	// it at run time).
	Bitmap *himap.CuiLayoutBitmap `json:"bitmap,omitempty"`
}

// CornerBinding names a run-time bound source by the Library's property name (docs/research/
// hud-layout.md section 5) with the normal-case value it states (VK78 in hand, "15" | "45"), or
// none when the document states none; Mark is CONFIRMED or INFERRED as the document marks it.
type CornerBinding struct {
	Name   string `json:"name"`
	Normal any    `json:"normal,omitempty"`
	Mark   string `json:"mark"`
}

// CornerRects is one case: only the widgets whose rectangles it changes.
type CornerRects map[string][4]float64

// CornerIconBoxes are the held (active) icon box and the stowed silhouette's box (the fill quad
// `@3c4b57` in the inactive state `75380a`) for one sprite index: Away is slot B stowed (A in
// hand), AwayA slot A stowed (B in hand), written only when it differs from Away. Each pair comes
// from one solve.
type CornerIconBoxes struct {
	Active [4]float64  `json:"active"`
	Away   [4]float64  `json:"away"`
	AwayA  *[4]float64 `json:"awayA,omitempty"`
}

// CornerSlotCase is one weapon slot case from one solve with per-instance inputs: per widget, what
// differs from the base (rectangle, own opacity after states, settled opacity, hidden at rest).
type CornerSlotCase struct {
	Rects   CornerRects        `json:"rects"`
	Opacity map[string]float64 `json:"opacity"`
	Settled map[string]float64 `json:"settled"`
	Hidden  map[string]bool    `json:"hidden"`
}

// CornerCases are the case groups; abilities and cradle are independent (no widget in both).
type CornerCases struct {
	Abilities map[string]CornerRects     `json:"abilities"`
	Cradle    map[string]CornerRects     `json:"cradle"`
	Icons     map[string]CornerIconBoxes `json:"icons"`
	// Slots are the weapon slot cases: `a` (A in hand, B empty), `a+b` (A in hand, B stowed),
	// `b+a` (B in hand, A stowed), `d` (D in hand, A and B faded out). The digits cases hold every
	// instance's numeric displays, so they serve whichever slot is in hand.
	Slots map[string]CornerSlotCase `json:"slots"`
	// Digits are the glyph cells of each `ammo:` cradle case (same keys).
	Digits map[string]CornerGlyphCells `json:"digits"`
}

// CornerLayout is the weapon corner's record (CornerLayout in the page model).
type CornerLayout struct {
	Warp    string                  `json:"warp"`
	Solver  string                  `json:"solver"`
	Widgets map[string]CornerWidget `json:"widgets"`
	// SlotInstances are the weapon slots' instance ids (CornerWidget.Instance) by slot: a, b, d.
	SlotInstances map[string]string `json:"slotInstances"`
	Cases   CornerCases             `json:"cases"`
	// DigitGroups name the numeric displays of each count; Notes the INFERRED inputs.
	DigitGroups CornerDigitGroups `json:"digitGroups"`
	Notes       []string          `json:"notes,omitempty"`
	// Spec is what every element draws, read by the reader the other HUD screens use (cuiSpecOf over
	// the same expanded tree): each screen-local element once (Nodes: its reals, colors in linear
	// light, bitmap reference, typeface and text id) and every binding (Binds). Widgets join to it
	// by their Node.
	Spec ReticleSpecPart `json:"spec"`
	// Strings are the English texts of the elements' prop_text_id (as ReticleScreens.Strings).
	Strings map[string]string `json:"strings,omitempty"`
	// Bindings name the run-time bound sources the Spec's Binds take, by source as Binds print it.
	Bindings map[string]CornerBinding `json:"bindings,omitempty"`
	// Buttons are the button-name StringIDs the ability slots' ActivationButtonString holds, by slot
	// ("grenade", "equipment"), and ButtonGlyphs each button name's glyph (cornerSlotButtons).
	Buttons      map[string]string            `json:"buttons,omitempty"`
	ButtonGlyphs map[string]CornerButtonGlyph `json:"buttonGlyphs,omitempty"`
}

// CornerButtonGlyph is a button's glyph on the gamepad glyph atlas: the atlas, its frame and the
// frame's size in texels.
type CornerButtonGlyph struct {
	Bitmap string `json:"bitmap"`
	Frame  int    `json:"frame"`
	Size   [2]int `json:"size"`
}

// cornerBindingTable is the Library's hud-layout.md section 5 (5.2, 5.5, 5.6) by source hash:
// the property name, the normal-case value it states and its mark. A source not here is a data
// context or a property the corner's bindings do not take from the game state.
var cornerBindingTable = map[string]CornerBinding{
	"c98968a4": {Name: "SpriteBitmap", Normal: "bc17adf1", Mark: "CONFIRMED"},
	"1358e45c": {Name: "SpriteFrameIndex", Normal: 2, Mark: "CONFIRMED"},
	"3cfa08e7": {Name: "AltSpriteBitmap", Normal: "e39747c8", Mark: "CONFIRMED"},
	"952073ae": {Name: "AltSpriteFrameIndex", Normal: 2, Mark: "CONFIRMED"},
	"30f4191e": {Name: "ItemDamageType", Mark: "CONFIRMED"},
	"dbaf43f0": {Name: "Name", Mark: "CONFIRMED"},
	"0156024e": {Name: "IsWeaponSlotActive", Normal: 1, Mark: "CONFIRMED"},
	"3128a056": {Name: "IsWeaponSlotEmpty", Normal: 0, Mark: "CONFIRMED"},
	"036077fc": {Name: "IsLargeImage", Normal: 0, Mark: "CONFIRMED"},
	"4f9a096b": {Name: "ShowAmmo", Normal: 1, Mark: "CONFIRMED"},
	"dd358ccd": {Name: "ShowAmmoAsPercentage", Normal: 0, Mark: "INFERRED"},
	"a71641c5": {Name: "CurrentAmmoInMagazine", Normal: 15, Mark: "CONFIRMED"},
	"7a2c915d": {Name: "TotalAmmo", Normal: 60, Mark: "CONFIRMED"},
	"0e68df11": {Name: "ReserveAmmo", Normal: 45, Mark: "CONFIRMED"},
	"b218e49d": {Name: "HasInfiniteAmmo", Normal: 0, Mark: "CONFIRMED"},
	"68fb6e7d": {Name: "HasBottomlessClip", Normal: 0, Mark: "INFERRED"},
	"bd295761": {Name: "IsAmmoLow", Normal: 0, Mark: "CONFIRMED"},
	"81071cc4": {Name: "IsReserveAmmoLow", Normal: 0, Mark: "CONFIRMED"},
	"dc6aee3b": {Name: "IsWeaponEmpty", Normal: 0, Mark: "CONFIRMED"},
	"309799c2": {Name: "AmmoAdded", Normal: 0, Mark: "CONFIRMED"},
	"4d82700b": {Name: "AmountAmmoAdded", Normal: 0, Mark: "CONFIRMED"},
	"495a1334": {Name: "WeaponPickedUp", Normal: 0, Mark: "CONFIRMED"},
	"64aabf0b": {Name: "AmmoDisplayDigitCount", Normal: 2, Mark: "CONFIRMED"},
	"eb870048": {Name: "CurrentAmmoInMagazineString", Normal: "15", Mark: "INFERRED"},
	"22ec16e5": {Name: "ReserveAmmoString", Normal: "45", Mark: "INFERRED"},
	"e9c11d55": {Name: "AmmoTypeIndex", Mark: "CONFIRMED"},
	"fb7c58fa": {Name: "NormalizedMagazineAmmo", Mark: "CONFIRMED"},
	"311a72e1": {Name: "MaxAmmoCountInMagazine", Mark: "CONFIRMED"},
	"5f944688": {Name: "NumberOfDeployments", Mark: "CONFIRMED"},
	"c29ca41e": {Name: "ItemTypesAvailableList", Mark: "INFERRED"},
	"921e95c3": {Name: "NormalizedTimeUntilAvailable", Mark: "CONFIRMED"},
	"22154ed6": {Name: "InverseNormalizedTimeUntilAvailable", Mark: "CONFIRMED"},
	"f53df2d4": {Name: "IsRecharging", Mark: "CONFIRMED"},
	"2b158036": {Name: "State", Mark: "CONFIRMED"},
	"e4d8d899": {Name: "Failure", Mark: "CONFIRMED"},
	"47dab65c": {Name: "HasUnlimitedEnergy", Normal: 0, Mark: "CONFIRMED"},
	"44641413": {Name: "ActivationButtonString", Mark: "CONFIRMED"},
}

// cornerBindingOf is a Binds source's entry: the source prints as a name or as "#<hash>".
func cornerBindingOf(source string) (CornerBinding, bool) {
	h := strings.TrimPrefix(source, "#")
	if b, ok := cornerBindingTable[h]; ok {
		return b, true
	}
	key := fmt.Sprintf("%08x", himap.CuiID(strings.ToLower(source)))
	b, ok := cornerBindingTable[key]
	return b, ok
}

// cornerLocalOf strips a list item copy's "~n" from a record id (the copy draws as its template).
func cornerLocalOf(id string) string {
	if i := strings.IndexByte(id, '~'); i >= 0 {
		return id[:i]
	}
	return id
}

// attachCornerDraw joins every widget (one per hosted instance: the corner hosts the cradle three
// times) to its element's draw attributes (one per screen-local element). instOf gives a record
// id's own spec node (cuiSpecOf writes one node per tree node, named `<screen>:<local id>`, so the
// three instances of a cradle element share that name). The first instance's values are written
// under the name; an instance whose values differ keeps its own node, `<name>/<record id>`. It
// writes the binds once each and the bindings they take. A record the join cannot place is an
// error: a widget without draw attributes would be a silent gap.
func attachCornerDraw(l *CornerLayout, spec cuiSpec, instOf func(recordID string) (cuiSpecNode, bool)) error {
	l.Spec = emptySpecPart()
	written := map[string]string{}
	keys := make([]string, 0, len(l.Widgets))
	for k := range l.Widgets {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		w := l.Widgets[k]
		n, ok := instOf(cornerLocalOf(k))
		if !ok || n.ID == "" {
			return fmt.Errorf("widget %s (%s): no element in the spec", k, w.Name)
		}
		b, _ := json.Marshal(n)
		id := n.ID
		if prev, done := written[id]; done && prev != string(b) {
			id = n.ID + "/" + k
		}
		if _, done := written[id]; !done {
			written[id] = string(b)
			n.ID = id
			l.Spec.Nodes = append(l.Spec.Nodes, n)
		}
		w.Node = id
		l.Widgets[k] = w
	}
	seen := map[string]bool{}
	l.Bindings = map[string]CornerBinding{}
	for _, b := range spec.Binds {
		j, _ := json.Marshal(b)
		if seen[string(j)] {
			continue
		}
		seen[string(j)] = true
		l.Spec.Binds = append(l.Spec.Binds, b)
		if e, ok := cornerBindingOf(b.Source); ok {
			l.Bindings[b.Source] = e
		}
	}
	// The visual states that set a color (the stowed slot's grey tint on `@d39bf8`, state `75380a`
	// on IsWeaponSlotActive with conversion 1, Library hud-layout.md 5.7): the solver applies the
	// states' reals (the slot cases' opacities), not their colors, so the page applies a state's
	// settled colors from here, entered by its trigger in each instance's data context.
	seenState := map[string]bool{}
	for _, s := range spec.States {
		colored := false
		for _, tr := range s.Anim.Tracks {
			if tr.Color && len(tr.Keys) > 0 {
				colored = true
				break
			}
		}
		if !colored {
			continue
		}
		j, _ := json.Marshal(s)
		if seenState[string(j)] {
			continue
		}
		seenState[string(j)] = true
		l.Spec.States = append(l.Spec.States, s)
		if e, ok := cornerBindingOf(s.Trigger.Source); ok {
			l.Bindings[s.Trigger.Source] = e
		}
	}
	return nil
}

// cornerInstances maps each tree node's record id (`%016x` of its tree id, as the solver's records
// name it) to its spec node: cuiSpecOf writes spec.Nodes in tree.Nodes order, one each.
func cornerInstances(tree himap.CuiTree, spec cuiSpec) (func(string) (cuiSpecNode, bool), error) {
	if len(spec.Nodes) != len(tree.Nodes) {
		return nil, fmt.Errorf("spec has %d nodes for %d tree nodes", len(spec.Nodes), len(tree.Nodes))
	}
	by := make(map[string]cuiSpecNode, len(tree.Nodes))
	for i, nd := range tree.Nodes {
		by[fmt.Sprintf("%016x", nd.ID)] = spec.Nodes[i]
	}
	return func(id string) (cuiSpecNode, bool) { n, ok := by[id]; return n, ok }, nil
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
		w := CornerWidget{Name: r.Name, Type: r.Type, Rect: r.Rect, Anchor: r.Anchor.Align, Opacity: r.Opacity, Parent: r.Parent, Bitmap: r.Bitmap,
			Settled: r.SettledOpacity, Hidden: r.SettledOpacity == 0, Instance: r.Instance}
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

// cornerItemBitmaps are the atlases the corner's sprite quads take from their ItemInfo at run time
// (Library hud-layout.md 5.5, 5.6): the weapon contour and fill (the SpriteBitmap and
// AltSpriteBitmap bindings' normal values), the grenades' sprite and alt sprite, and the
// equipment's sprite (`hudSources`, `grenadeAltSprite`). No spec node names them (their quads
// author the fill atlas or nothing), so the served set would lack them. Sorted.
func cornerItemBitmaps() []string {
	seen := map[string]bool{}
	var out []string
	add := func(id string) {
		if id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	for _, name := range []string{"SpriteBitmap", "AltSpriteBitmap"} {
		for _, b := range cornerBindingTable {
			if s, ok := b.Normal.(string); ok && b.Name == name {
				add(s)
			}
		}
	}
	for _, src := range hudSources {
		add(fmt.Sprintf("%08x", src.atlas))
	}
	add(fmt.Sprintf("%08x", uint32(grenadeAltSprite)))
	// The LB / RB labels' gamepad glyph atlas (cornerSlotButtons).
	add(fmt.Sprintf("%08x", uint32(cornerButtonAtlas)))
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

// rectIn is the rectangle of the record with the local id in the instance (first in tree order).
func (f cornerFlat) rectIn(instance, local string) ([4]float64, bool) {
	for _, k := range f.order {
		if r := f.recs[k]; r.Instance == instance && r.Local == local {
			return r.Rect, true
		}
	}
	return [4]float64{}, false
}

// slotSolves are the weapon slot cases' per-instance inputs (Library hud-layout.md 5.7, 5.9): the
// stowed slot takes the inactive state `75380a`; an empty slot's IsWeaponSlotEmpty hides `@2b62e3`;
// D in hand takes the cradle's `@2d003d` and A and B are not active.
func slotSolves() map[string]cornerSolve {
	a, b := cornerSlotHosts["a"], cornerSlotHosts["b"]
	return map[string]cornerSolve{
		"a":   {sets: append(append([]string(nil), cornerSets...), b+"/"+slotEmptyHidden)},
		"a+b": {states: []string{b + "/" + stateSlotAway}},
		"b+a": {states: []string{a + "/" + stateSlotAway}},
		"d":   {states: []string{stateDActive, a + "/" + stateSlotAway, b + "/" + stateSlotAway}},
	}
}

// slotCases solves each weapon slot case once and lists, per widget, what differs from base. Every
// slot instance must be named.
func slotCases(solve cornerSolver, base cornerFlat, slots map[string]string) (map[string]CornerSlotCase, error) {
	for _, s := range []string{"a", "b", "d"} {
		if _, ok := slots[s]; !ok {
			return nil, fmt.Errorf("weapon slot %s (@%s) has no instance", s, cornerSlotHosts[s])
		}
	}
	out := map[string]CornerSlotCase{}
	for key, o := range slotSolves() {
		f, err := solve(o)
		if err != nil {
			return nil, fmt.Errorf("slot case %s: %w", key, err)
		}
		c := CornerSlotCase{Rects: rectsDiff(base.rects(), f.rects()), Opacity: map[string]float64{}, Settled: map[string]float64{}, Hidden: map[string]bool{}}
		for id, r := range f.recs {
			b, ok := base.recs[id]
			if !ok {
				continue
			}
			if r.Opacity != b.Opacity {
				c.Opacity[id] = r.Opacity
			}
			if r.SettledOpacity != b.SettledOpacity {
				c.Settled[id] = r.SettledOpacity
			}
			if h := r.SettledOpacity == 0; h != (b.SettledOpacity == 0) {
				c.Hidden[id] = h
			}
		}
		out[key] = c
	}
	return out, nil
}

// buildCornerRecord solves every case and writes the record. frames is the icon atlas's frame
// count; images a bitmap's image count (0 when unknown); slots the weapon slots' instance ids (a,
// b, d: CuiLayoutRecord.Instance).
func buildCornerRecord(solve cornerSolver, frames int, images func(bitmap string) int, slots map[string]string) (CornerLayout, error) {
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
	if out.Cases.Slots, err = slotCases(solve, full, slots); err != nil {
		return CornerLayout{}, err
	}
	out.SlotInstances = slots
	stowedB := []string{cornerSlotHosts["b"] + "/" + stateSlotAway}
	stowedA := []string{cornerSlotHosts["a"] + "/" + stateSlotAway}
	for k := 0; k < frames; k++ {
		sprites := make([]string, len(cornerIconQuads))
		for i, q := range cornerIconQuads {
			sprites[i] = fmt.Sprintf("%s=%08x:%d", q, cornerIconFill, k)
		}
		var box CornerIconBoxes
		// One solve: A in hand (its icon box), B stowed (its fill silhouette's box).
		f, err := solve(cornerSolve{states: stowedB, sprites: sprites})
		if err != nil {
			return CornerLayout{}, fmt.Errorf("icon %d, B stowed: %w", k, err)
		}
		var ok bool
		if box.Active, ok = f.rectIn(slots["a"], "@"+cornerIconQuads[0]); !ok {
			return CornerLayout{}, fmt.Errorf("icon quad @%s not in slot A (%s)", cornerIconQuads[0], slots["a"])
		}
		if box.Away, ok = f.rectIn(slots["b"], "@"+slotFill); !ok {
			return CornerLayout{}, fmt.Errorf("fill quad @%s not in slot B (%s)", slotFill, slots["b"])
		}
		// One solve: B in hand, A stowed.
		g, err := solve(cornerSolve{states: stowedA, sprites: sprites})
		if err != nil {
			return CornerLayout{}, fmt.Errorf("icon %d, A stowed: %w", k, err)
		}
		awayA, ok := g.rectIn(slots["a"], "@"+slotFill)
		if !ok {
			return CornerLayout{}, fmt.Errorf("fill quad @%s not in slot A (%s)", slotFill, slots["a"])
		}
		if awayA != box.Away {
			box.AwayA = &awayA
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
	rec, err := buildCornerRecord(solveCornerWith(tree, screens, size, count, cornerFonts(ix)), frames, images, cornerSlotInstances(tree))
	if err != nil {
		return CornerLayout{}, err
	}
	// What each widget draws: the same reader the other HUD screens are exported with, over the
	// same expanded tree, joined per instance.
	spec, err := reticleSpecOfTree(tree, screens, extract)
	if err != nil {
		return CornerLayout{}, fmt.Errorf("corner spec: %w", err)
	}
	inst, err := cornerInstances(tree, spec)
	if err != nil {
		return CornerLayout{}, err
	}
	if err := attachCornerDraw(&rec, spec, inst); err != nil {
		return CornerLayout{}, err
	}
	// The LB / RB labels: each slot's button and its glyph's frame size on the gamepad glyph atlas.
	rec.Buttons = map[string]string{}
	rec.ButtonGlyphs = map[string]CornerButtonGlyph{}
	for slot, button := range cornerSlotButtons {
		frame, ok := cornerButtonFrames[button]
		if !ok {
			continue
		}
		im, _, _, ok := atlasImageInfo(ix, cornerButtonAtlas, frame)
		if !ok {
			return CornerLayout{}, fmt.Errorf("button glyph atlas %08x frame %d not found", cornerButtonAtlas, frame)
		}
		rec.Buttons[slot] = button
		rec.ButtonGlyphs[button] = CornerButtonGlyph{Bitmap: fmt.Sprintf("%08x", uint32(cornerButtonAtlas)), Frame: frame, Size: [2]int{im.W, im.H}}
	}
	return rec, nil
}

// The ability slots' LB / RB labels (`@1e6082`, bd9fbb75): a text whose prop_text_id binds
// ActivationButtonString (`#44641413`, a StringID at +0x144 of the ability data object, CONFIRMED).
// The default gamepad bindings put throw_grenade on the Left Shoulder and use_equipment on the Right
// (`libtool input`, CONFIRMED); that the slot's string holds that button's name StringID
// (`button_left_bumper` a95af9c6 "Left Bumper", `button_right_bumper` 51df07a9 "Right Bumper") is
// INFERRED (its writer is not found). The gamepad glyph dictionaries (`bitd` 4fdee4b5 and c2a35119,
// the `wigl` keyboard layout bitmap remappings; Library bitd-decode.md, 36-byte entries: name at +0,
// bitm at +0xc, frame at +0x20) map both names to the atlas `bitm 1814877d`, "Left Bumper" frame 10
// and "Right Bumper" frame 11 (82 x 44 pills; CONFIRMED by the Library's bitd reader). Keyboard and
// mouse bindings would name other entries of the same dictionaries (the keyboard keys on a8320ee3);
// this viewer shows the gamepad's.
var cornerSlotButtons = map[string]string{"grenade": "a95af9c6", "equipment": "51df07a9"}

// cornerButtonAtlas and cornerButtonFrames: the gamepad glyph dictionary's atlas and each button
// name's frame on it (see cornerSlotButtons).
const cornerButtonAtlas = 0x1814877d

var cornerButtonFrames = map[string]int{"a95af9c6": 10, "51df07a9": 11}

// cornerCradleScreen is the cradle screen whose bindings target the weapon slots.
const cornerCradleScreen = 0x869eb7e0

// cornerSlotInstances names the weapon slots' instances (the solver's composed root ids) by the
// ids the cradle's bindings target (cornerSlotHosts).
func cornerSlotInstances(tree himap.CuiTree) map[string]string {
	out := map[string]string{}
	for _, r := range himap.CuiLayoutInstances(tree) {
		if r.HostScreen != cornerCradleScreen {
			continue
		}
		for s, h := range cornerSlotHosts {
			if r.Host == h {
				out[s] = r.ID
			}
		}
	}
	return out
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
		states := append(append([]string(nil), cornerRestStates...), o.states...)
		l, err := himap.SolveCuiLayout(tree, screens, himap.CuiLayoutOptions{CanvasW: 3840, CanvasH: 2160,
			States: states, Sets: sets, Sprites: o.sprites, Items: items, Texts: texts, BitmapSize: size, BitmapCount: count, Font: font})
		if err != nil {
			return cornerFlat{}, err
		}
		return flattenLayout(l.Records), nil
	}
}
