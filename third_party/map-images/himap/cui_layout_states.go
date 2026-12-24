// LOCAL-CHANGE (infinite-theater-3d): carried from the Library's mapextractor/internal/himap by
// tools/sync-library-himap.mjs at CuiLayoutSolverRevision (see third_party/README.md); do not edit.
// Package himap — cui_layout_states.go: what the CUI layout solver (cui_layout.go) needs beyond
// the rest values: the screen's visual states (each plays an animation whose last keyframes are
// the state's settled values), values a caller pins (what a data binding supplies at run time:
// a real, a quad's bitmap and record), and the list of layout properties a binding drives (so a
// rest rectangle that depends on game data says so).
package himap

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// cuiLayoutProps are the properties the solver reads (a state or binding on any other property
// does not move a rectangle).
var cuiLayoutProps = map[string]bool{
	"prop_width": true, "prop_height": true, "prop_margin_left": true, "prop_margin_right": true,
	"prop_margin_top": true, "prop_margin_bottom": true, "prop_horizontal_alignment": true,
	"prop_vertical_alignment": true, "prop_padding_left": true, "prop_padding_right": true,
	"prop_padding_top": true, "prop_padding_bottom": true, "gutterwidth": true, "gutterheight": true,
	"prop_orientation": true, "prop_resize_width_to_content": true, "prop_resize_height_to_content": true,
	"prop_visible": true, "prop_collapse_when_not_visible": true, "prop_offset_x": true, "prop_offset_y": true,
	"prop_pivot_x": true, "prop_pivot_y": true, "prop_scale_x": true, "prop_scale_y": true,
	"prop_bitmap_reference": true, "prop_sprite_frame": true, "prop_scale_to_bounds": true,
	// A numeric display sizes itself from these (cui_layout_measure.go), and a text from its
	// string (a bound number's included).
	"asciitext": true, "characterlist": true, "paddingcharacter": true, "paddingcount": true,
	"tracking": true, "prop_number_value": true,
}

// CuiLayoutState is one visual state that moves or resizes an element.
type CuiLayoutState struct {
	// Screen is the GlobalID of the screen that holds the state.
	Screen uint32
	// Group is the state group's name; State the state's short local id (what
	// CuiLayoutOptions.States takes).
	Group string
	State string
	// Trigger is the binding that enters the state.
	Trigger CuiBinding
	// Changes are the settled values it sets, "@<local>.<prop>=<value>".
	Changes []string
}

// CuiLayoutStates lists the states of every screen whose animation changes a layout property,
// with their settled values (last keyframes), screens in GlobalID order.
func CuiLayoutStates(screens map[uint32]CuiScreen) []CuiLayoutState {
	n := CuiName
	var ids []uint32
	for id := range screens {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	var out []CuiLayoutState
	for _, id := range ids {
		for _, g := range screens[id].StateGroups {
			for _, st := range g.States {
				row := CuiLayoutState{Screen: id, Group: n(g.Name), State: cuiShort(st.ID), Trigger: st.Trigger}
				for _, c := range st.Animation.Components {
					for _, p := range c.Reals {
						if !cuiLayoutProps[n(p.Name)] || len(p.Keys) == 0 {
							continue
						}
						row.Changes = append(row.Changes, fmt.Sprintf("@%s.%s=%g", cuiShort(c.ID), n(p.Name), p.Keys[len(p.Keys)-1].Real))
					}
				}
				if len(row.Changes) > 0 {
					out = append(out, row)
				}
			}
		}
	}
	return out
}

// cuiApplyLayoutStates sets, on every instance of a screen holding one of the named states, the
// settled value (last keyframe) of each real its animation drives. It returns the states found.
func cuiApplyLayoutStates(t *CuiTree, screens map[uint32]CuiScreen, want []string) []string {
	wanted := map[string]bool{}
	for _, w := range want {
		wanted[strings.TrimPrefix(strings.ToLower(w), "@")] = true
	}
	var found []string
	for _, inst := range t.Instances {
		s := screens[inst.Screen]
		for _, g := range s.StateGroups {
			for _, st := range g.States {
				if !wanted[cuiShort(st.ID)] {
					continue
				}
				found = append(found, cuiShort(st.ID))
				for _, c := range st.Animation.Components {
					nd, ok := t.Node(c.ID ^ inst.Key)
					if !ok {
						continue
					}
					for _, p := range c.Reals {
						if len(p.Keys) > 0 {
							cuiSetReal(&nd.Props, p.Name, p.Keys[len(p.Keys)-1].Real)
						}
					}
				}
			}
		}
	}
	return found
}

// cuiSetReal sets a real property (a long of the same name is dropped: the value replaces it).
func cuiSetReal(p *CuiProperties, name uint32, v float32) {
	for i := range p.Longs {
		if p.Longs[i].Name == name {
			p.Longs = append(p.Longs[:i:i], p.Longs[i+1:]...)
			break
		}
	}
	for i := range p.Reals {
		if p.Reals[i].Name == name {
			p.Reals[i].Value, p.Reals[i].Resource = v, 0
			return
		}
	}
	p.Reals = append(p.Reals, CuiReal{Name: name, Value: v})
}

// cuiApplyLayoutSets applies "<local>.<prop>=<value>" to every element whose local id is
// <local> (all instances).
func cuiApplyLayoutSets(t *CuiTree, sets []string) error {
	for _, s := range sets {
		lhs, val, ok := strings.Cut(s, "=")
		local, prop, ok2 := strings.Cut(strings.TrimPrefix(lhs, "@"), ".")
		if !ok || !ok2 {
			return fmt.Errorf("-set wants <local id>.<property>=<value>, got %q", s)
		}
		v, err := strconv.ParseFloat(val, 32)
		if err != nil {
			return fmt.Errorf("-set %q: %w", s, err)
		}
		hit := false
		for i := range t.Nodes {
			if cuiShort(t.Local(&t.Nodes[i])) == strings.ToLower(local) {
				cuiSetReal(&t.Nodes[i].Props, CuiID(prop), float32(v))
				hit = true
			}
		}
		if !hit {
			return fmt.Errorf("-set %q: no element @%s", s, local)
		}
	}
	return nil
}

// cuiParseTagID parses a tag GlobalID in hex, with or without "0x".
func cuiParseTagID(s string) (uint32, error) {
	s = strings.TrimSpace(s)
	if v, ok := strings.CutPrefix(s, "0x"); ok {
		s = v
	}
	v, err := strconv.ParseUint(s, 16, 32)
	if err != nil {
		return 0, fmt.Errorf("tag id %q is not hex", s)
	}
	return uint32(v), nil
}

// cuiApplyLayoutSprites applies "<local>=<bitm id>:<record>" (what the weapon data context binds
// to an icon quad: a weapon's UI display info sprite and sprite index).
func cuiApplyLayoutSprites(t *CuiTree, sprites []string) error {
	for _, s := range sprites {
		local, rhs, ok := strings.Cut(strings.TrimPrefix(s, "@"), "=")
		bid, frame, ok2 := strings.Cut(rhs, ":")
		if !ok || !ok2 {
			return fmt.Errorf("-sprite wants <local id>=<bitm id>:<record>, got %q", s)
		}
		id, err := cuiParseTagID(bid)
		if err != nil {
			return err
		}
		f, err := strconv.Atoi(frame)
		if err != nil {
			return fmt.Errorf("-sprite %q: %w", s, err)
		}
		hit := false
		ref := CuiID("prop_bitmap_reference")
		for i := range t.Nodes {
			nd := &t.Nodes[i]
			if cuiShort(t.Local(nd)) != strings.ToLower(local) {
				continue
			}
			hit = true
			cuiSetReal(&nd.Props, CuiID("prop_sprite_frame"), float32(f))
			done := false
			for k := range nd.Props.TagRefs {
				if nd.Props.TagRefs[k].Name == ref {
					nd.Props.TagRefs[k].Value = CuiTagRef{ID: id, Group: "bitm"}
					done = true
				}
			}
			if !done {
				nd.Props.TagRefs = append(nd.Props.TagRefs, CuiTagRefProperty{Name: ref, Value: CuiTagRef{ID: id, Group: "bitm"}})
			}
		}
		if !hit {
			return fmt.Errorf("-sprite %q: no element @%s", s, local)
		}
	}
	return nil
}

// cuiLayoutBound maps each element's id to the layout properties a binding drives, "prop <-
// source" (the "bound at run time" bookkeeping).
func cuiLayoutBound(t CuiTree, screens map[uint32]CuiScreen) map[uint64][]string {
	n := CuiName
	out := map[uint64][]string{}
	for _, inst := range t.Instances {
		for _, b := range screens[inst.Screen].Bindings {
			if !cuiLayoutProps[n(b.TargetProperty)] {
				continue
			}
			nd, ok := t.Node(b.TargetID ^ inst.Key)
			if !ok {
				continue
			}
			src := n(b.SourceName)
			if b.SourceType != 0 {
				src = n(b.SourceType)
			}
			if b.SourceID != 0 {
				if s, ok := t.Node(b.SourceID ^ inst.Key); ok {
					src = n(s.Type) + " @" + cuiShort(t.Local(s))
				}
			}
			out[nd.ID] = append(out[nd.ID], fmt.Sprintf("%s <- %s.%s", n(b.TargetProperty), src, n(b.SourceProperty)))
		}
	}
	return out
}
