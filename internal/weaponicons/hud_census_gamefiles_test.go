// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weaponicons

// hud_census_gamefiles_test.go: the record side of the HUD coverage census (docs/research/hud-coverage.md).
// It builds reticle-screens.json from the install exactly as the HUD set does, then, for every screen
// the export handles (each weapon family's hip screen and sight screen, the Hud screens, the weapon
// corner `ecab1ddc`), reads the screen again with its templates and writes what the RECORD holds: every
// element with its kind and the names of every property it sets (all eight property kinds, including
// the two cuiSpecOf does not carry), the template placements, the subscreens it loads, the overlays and
// screen pseudo-component values the expansion does not use, the animated string-id tracks the spec
// drops, and the full drawing spec cuiSpecOf makes of it (the stage before the export splits it into
// template and weapon parts). The page side (web model/hudCensus.census.test.ts) reads both files,
// merges each screen as the viewer does and runs the painter's own prim code over it.
//
// Run through `node tools/hud-census.mjs` (game files needed); HUD_CENSUS_OUT picks the folder, by
// default web/test-output/hud-census (gitignored). Nothing it writes is committed: it is game-derived.

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// censusNode is one element of a screen's record.
type censusNode struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Name     string `json:"name"`
	Screen   string `json:"screen"`
	Instance int    `json:"instance"`
	// Props are the property names it sets, by kind (longs, reals, stringIds, componentPtrs, tagRefs,
	// strings, colors); Events the number of event entries.
	Props     map[string][]string `json:"props,omitempty"`
	Events    int                 `json:"events,omitempty"`
	Subscreen string              `json:"subscreen,omitempty"`
}

// censusScreen is one screen's record.
type censusScreen struct {
	ID     string   `json:"id"`
	Kind   string   `json:"kind"`
	Owners []string `json:"owners"`
	Nodes  []censusNode `json:"nodes"`
	// Placements counts each screen's instances in the tree (the top screen is 1).
	Placements map[string]int `json:"placements"`
	Missing    []string       `json:"missing,omitempty"`
	Cycles     int            `json:"cycles,omitempty"`
	// UnmatchedValues and UnmatchedRenames: overlay values and template renames naming no element.
	UnmatchedValues  int `json:"unmatchedValues,omitempty"`
	UnmatchedRenames int `json:"unmatchedRenames,omitempty"`
	// UnusedOverlays: overlays (resolution or theme variants) the expansion does not read, summed over the screens.
	UnusedOverlays int `json:"unusedOverlays,omitempty"`
	// ScreenProps: the property names the screens' "screen" pseudo-component sets (not carried by the spec).
	ScreenProps []string `json:"screenProps,omitempty"`
	// StringTracks: animated string-id properties (overlay animations and states), which the spec drops.
	StringTracks []string `json:"stringTracks,omitempty"`
	// Expressions: all of the screens' expressions placed per instance; the spec keeps them all, the
	// export only those whose id names an element.
	Expressions int `json:"expressions"`
	// Spec is cuiSpecOf of the expanded screen: the stage before the export.
	Spec ReticleSpecPart `json:"spec"`
}

// censusRecord is hud-census-record.json.
type censusRecord struct {
	Version int             `json:"version"`
	Screens []censusScreen  `json:"screens"`
}

// TestHudCensusFromGame writes HUD_CENSUS_OUT/reticle-screens.json (the export) and
// hud-census-record.json (the records) for the census.
func TestHudCensusFromGame(t *testing.T) {
	out := os.Getenv("HUD_CENSUS_OUT")
	if out == "" {
		out = filepath.Join("..", "..", "web", "test-output", "hud-census")
	}
	if err := os.MkdirAll(out, 0o755); err != nil {
		t.Fatal(err)
	}
	ix := buildIndex("")
	if _, _, err := buildReticleScreens(context.Background(), ix, out); err != nil {
		t.Fatalf("build: %v", err)
	}
	blob, err := os.ReadFile(filepath.Join(out, ReticleScreensName))
	if err != nil {
		t.Fatal(err)
	}
	var r ReticleScreens
	if err := json.Unmarshal(blob, &r); err != nil {
		t.Fatal(err)
	}
	extract := func(id uint32) ([]byte, error) {
		ref, ok := pickRef(ix.byID[id])
		if !ok {
			return nil, fmt.Errorf("tag %08x not found", id)
		}
		return ix.extract(ref)
	}
	// The screens the export handles, with who uses each, listed from the export itself.
	type want struct {
		kind   string
		owners []string
	}
	screens := map[string]*want{}
	add := func(id, kind, owner string) {
		if id == "" {
			return
		}
		w := screens[id]
		if w == nil {
			w = &want{kind: kind}
			screens[id] = w
		}
		w.owners = append(w.owners, owner)
	}
	keys := make([]string, 0, len(r.Weapons))
	for k := range r.Weapons {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		add(r.Weapons[k].Screen, "hip", k)
		add(r.Weapons[k].Scope, "scope", k)
	}
	for id := range r.Hud {
		add(id, "hud", "hud")
	}
	for id := range r.Layout {
		add(id, "corner", "weapon corner")
	}
	ids := make([]string, 0, len(screens))
	for id := range screens {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	rec := censusRecord{Version: ReticleScreensVersion}
	for _, id := range ids {
		var v uint64
		if _, err := fmt.Sscanf(id, "%x", &v); err != nil {
			t.Fatalf("screen id %q: %v", id, err)
		}
		cs, err := censusScreenOf(uint32(v), extract)
		if err != nil {
			t.Fatalf("screen %s: %v", id, err)
		}
		cs.Kind, cs.Owners = screens[id].kind, screens[id].owners
		rec.Screens = append(rec.Screens, cs)
		t.Logf("%s %-6s %3d elements %3d binds %3d states %2d anims, owners %v", id, cs.Kind, len(cs.Nodes), len(cs.Spec.Binds), len(cs.Spec.States), len(cs.Spec.Anims), cs.Owners)
	}
	b, err := json.Marshal(rec)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(out, "hud-census-record.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Logf("%d screens written to %s", len(rec.Screens), out)
}

// censusScreenOf reads screen `root` with its templates into its census record.
func censusScreenOf(root uint32, extract func(uint32) ([]byte, error)) (censusScreen, error) {
	tree, screens, err := expandCuiTree(root, extract)
	if err != nil {
		return censusScreen{}, err
	}
	spec, err := reticleSpecOfTree(tree, screens, extract)
	if err != nil {
		return censusScreen{}, err
	}
	if len(spec.Nodes) != len(tree.Nodes) {
		return censusScreen{}, fmt.Errorf("spec has %d elements for %d in the tree", len(spec.Nodes), len(tree.Nodes))
	}
	n := himap.CuiName
	cs := censusScreen{ID: fmt.Sprintf("%08x", root), Placements: map[string]int{}}
	for i, nd := range tree.Nodes {
		c := censusNode{ID: spec.Nodes[i].ID, Type: n(nd.Type), Name: n(nd.Name), Screen: fmt.Sprintf("%08x", nd.Screen), Instance: nd.Instance, Events: len(nd.Props.Events)}
		if nd.Subscreen != 0 {
			c.Subscreen = fmt.Sprintf("%08x", nd.Subscreen)
		}
		c.Props = propNames(nd.Props)
		cs.Nodes = append(cs.Nodes, c)
	}
	seenScreenProp := map[string]bool{}
	for _, in := range tree.Instances {
		cs.Placements[fmt.Sprintf("%08x", in.Screen)]++
		for kind, names := range propNames(in.Props) {
			for _, p := range names {
				k := kind + ":" + p
				if !seenScreenProp[k] {
					seenScreenProp[k] = true
					cs.ScreenProps = append(cs.ScreenProps, k)
				}
			}
		}
	}
	sort.Strings(cs.ScreenProps)
	for _, m := range tree.Missing {
		cs.Missing = append(cs.Missing, fmt.Sprintf("%08x", m))
	}
	cs.Cycles = tree.Cycles
	for _, v := range tree.UnmatchedValues {
		cs.UnmatchedValues += v
	}
	for _, v := range tree.UnmatchedRenames {
		cs.UnmatchedRenames += v
	}
	sids := make([]uint32, 0, len(screens))
	for sid := range screens {
		sids = append(sids, sid)
	}
	sort.Slice(sids, func(i, j int) bool { return sids[i] < sids[j] })
	for _, sid := range sids {
		s := screens[sid]
		if cs.Placements[fmt.Sprintf("%08x", sid)] == 0 {
			continue
		}
		if len(s.Overlays) > 1 {
			cs.UnusedOverlays += len(s.Overlays) - 1
		}
		cs.Expressions += len(s.Expressions) * cs.Placements[fmt.Sprintf("%08x", sid)]
		strTracks := func(where string, a himap.CuiAnimation) {
			for _, c := range a.Components {
				for _, p := range c.StringIDs {
					cs.StringTracks = append(cs.StringTracks, fmt.Sprintf("%08x %s %s %s", sid, where, n(a.Name), n(p.Name)))
				}
			}
		}
		if o, ok := himap.CuiOverlayFor(s); ok {
			for _, a := range o.Animations {
				strTracks("overlay", a)
			}
		}
		for _, g := range s.StateGroups {
			for _, st := range g.States {
				strTracks("state", st.Animation)
			}
		}
	}
	cs.Spec = emptySpecPart()
	cs.Spec.Nodes = append(cs.Spec.Nodes, spec.Nodes...)
	cs.Spec.Binds = append(cs.Spec.Binds, spec.Binds...)
	cs.Spec.Exprs = append(cs.Spec.Exprs, spec.Exprs...)
	cs.Spec.Anims = append(cs.Spec.Anims, spec.Anims...)
	cs.Spec.States = append(cs.Spec.States, spec.States...)
	return cs, nil
}

// propNames lists the property names a property set holds, by kind.
func propNames(p himap.CuiProperties) map[string][]string {
	n := himap.CuiName
	out := map[string][]string{}
	put := func(kind string, name uint32) { out[kind] = append(out[kind], n(name)) }
	for _, v := range p.Longs {
		put("longs", v.Name)
	}
	for _, v := range p.Reals {
		put("reals", v.Name)
	}
	for _, v := range p.StringIDs {
		put("stringIds", v.Name)
	}
	for _, v := range p.ComponentPtrs {
		put("componentPtrs", v.Name)
	}
	for _, v := range p.TagRefs {
		put("tagRefs", v.Name)
	}
	for _, v := range p.Strings {
		put("strings", v.Name)
	}
	for _, v := range p.Colors {
		put("colors", v.Name)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}
