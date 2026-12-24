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

// CuiLayoutInstance is one hosted screen instance (a template placed in the tree), as a prefixed
// layout input names it ("<instance>/<local>", CuiLayoutOptions) and as CuiLayoutRecord.Instance
// reports it.
type CuiLayoutInstance struct {
	// Index is the instance's index in CuiTree.Instances (1 and up; 0 is the top screen).
	Index int
	// ID is the instance root's composed id (the instance key's low 24 bits XOR the root's local
	// id), 6 hex digits in the top screen's numbering: the last 6 digits of the root's record id.
	ID string
	// Record is the root's record id (16 hex digits).
	Record string
	// Host is the root's id in the numbering of the screen that placed the instance (6 hex
	// digits): the id that screen's bindings target (the cradle's SwapSlotA -> @25c289).
	Host string
	// Outer are the root's ids in the numbering of each screen further out, from the placing
	// screen's host to the top screen's child (the abilities screen's own numbering of a slot
	// placed through a slot frame screen), each with its screen.
	Outer []CuiLayoutInstanceID
	// Name is the root's component name (after the placing screens' renames).
	Name string
	// Screen is the instance's screen; HostScreen the screen that placed it.
	Screen, HostScreen uint32
}

// CuiLayoutInstanceID is an instance root's id in one enclosing screen's numbering.
type CuiLayoutInstanceID struct {
	ID     string
	Screen uint32
}

func (r CuiLayoutInstance) String() string {
	s := fmt.Sprintf("%s (cusc %08x root %s; record %s; %s in cusc %08x", r.ID, r.Screen, r.Name, r.Record, r.Host, r.HostScreen)
	for _, o := range r.Outer {
		s += fmt.Sprintf(", %s in cusc %08x", o.ID, o.Screen)
	}
	return s + ")"
}

// CuiLayoutInstances lists the tree's hosted instances in tree order, each named by its root (the
// first widget the instance places directly under its parent element; an instance that places no
// element is left out).
func CuiLayoutInstances(t CuiTree) []CuiLayoutInstance {
	var out []CuiLayoutInstance
	for i := 1; i < len(t.Instances); i++ {
		inst := t.Instances[i]
		var root *CuiNode
		for _, k := range t.Children(inst.Parent) {
			nd := &t.Nodes[k]
			if nd.Instance != i {
				continue
			}
			if root == nil {
				root = nd
			}
			if cuiLayoutWidgetType(CuiName(nd.Type)) {
				root = nd
				break
			}
		}
		if root == nil {
			continue
		}
		r := CuiLayoutInstance{Index: i, ID: cuiShort(root.ID), Record: fmt.Sprintf("%016x", root.ID),
			Name: CuiName(root.Name), Screen: inst.Screen}
		if up := inst.Up; up >= 0 && up < len(t.Instances) {
			r.Host, r.HostScreen = cuiShort(root.ID^t.Instances[up].Key), t.Instances[up].Screen
			for o := t.Instances[up].Up; o > 0 && o < len(t.Instances); o = t.Instances[o].Up {
				r.Outer = append(r.Outer, CuiLayoutInstanceID{ID: cuiShort(root.ID ^ t.Instances[o].Key), Screen: t.Instances[o].Screen})
			}
		}
		out = append(out, r)
	}
	return out
}

// cuiLayoutResolveInstance returns the instance index a prefix names: the root's composed id or
// record id first, then its id in the placing screen's numbering, then in each screen further
// out, then its component name. A prefix that names none, or more than one, is an error listing
// the instances.
func cuiLayoutResolveInstance(refs []CuiLayoutInstance, tok string) (int, error) {
	tok = strings.ToLower(strings.TrimPrefix(strings.TrimSpace(tok), "@"))
	tests := []func(CuiLayoutInstance) bool{
		func(r CuiLayoutInstance) bool { return tok == r.ID || tok == r.Record },
		func(r CuiLayoutInstance) bool { return tok == r.Host },
	}
	depth := 0
	for _, r := range refs {
		depth = max(depth, len(r.Outer))
	}
	for k := 0; k < depth; k++ {
		tests = append(tests, func(r CuiLayoutInstance) bool { return k < len(r.Outer) && tok == r.Outer[k].ID })
	}
	tests = append(tests, func(r CuiLayoutInstance) bool { return tok == strings.ToLower(r.Name) })
	for _, by := range tests {
		var hit []CuiLayoutInstance
		for _, r := range refs {
			if by(r) {
				hit = append(hit, r)
			}
		}
		switch {
		case len(hit) == 1:
			return hit[0].Index, nil
		case len(hit) > 1:
			return 0, fmt.Errorf("instance %q names %d instances: %s", tok, len(hit), cuiLayoutInstanceList(hit))
		}
	}
	if len(refs) == 0 {
		return 0, fmt.Errorf("instance %q: this tree hosts no screen instance", tok)
	}
	return 0, fmt.Errorf("instance %q names no hosted instance; the instances: %s", tok, cuiLayoutInstanceList(refs))
}

func cuiLayoutInstanceList(refs []CuiLayoutInstance) string {
	var s []string
	for _, r := range refs {
		s = append(s, r.String())
	}
	return strings.Join(s, ", ")
}

// cuiLayoutSplitInstance splits "<instance>/<rest>" when the "/" comes before any "=" (so a value
// may hold a "/"); inst is "" for an unprefixed input.
func cuiLayoutSplitInstance(s string) (inst, rest string) {
	slash := strings.IndexByte(s, '/')
	if slash < 0 {
		return "", s
	}
	if eq := strings.IndexByte(s, '='); eq >= 0 && eq < slash {
		return "", s
	}
	return s[:slash], s[slash+1:]
}

// cuiLayoutUnder reports whether instance i is instance anc or placed (at any depth) inside it.
func cuiLayoutUnder(t *CuiTree, i, anc int) bool {
	for ; i > 0 && i < len(t.Instances); i = t.Instances[i].Up {
		if i == anc {
			return true
		}
	}
	return false
}

// cuiLayoutScopedInput is one input with its instance scope (-1: every instance).
type cuiLayoutScopedInput struct {
	Inst      int
	Prefix, S string
}

// cuiLayoutScope orders inputs for application: the unprefixed ones first (every instance), then
// the prefixed ones, each resolved to its instance, so a prefixed input wins for its instance.
func cuiLayoutScope(t *CuiTree, in []string) ([]cuiLayoutScopedInput, error) {
	var plain, scoped []cuiLayoutScopedInput
	var refs []CuiLayoutInstance
	resolved := false
	for _, s := range in {
		pre, rest := cuiLayoutSplitInstance(s)
		if pre == "" {
			plain = append(plain, cuiLayoutScopedInput{Inst: -1, S: s})
			continue
		}
		if !resolved {
			refs, resolved = CuiLayoutInstances(*t), true
		}
		i, err := cuiLayoutResolveInstance(refs, pre)
		if err != nil {
			return nil, fmt.Errorf("%q: %w", s, err)
		}
		scoped = append(scoped, cuiLayoutScopedInput{Inst: i, Prefix: pre, S: rest})
	}
	return append(plain, scoped...), nil
}

// cuiLayoutScopeMap splits a map keyed by "<local>" or "<instance>/<local>" into the unprefixed
// map (m itself when nothing is prefixed) and, per instance index, the prefixed entries.
func cuiLayoutScopeMap[V any](t *CuiTree, m map[string]V) (map[string]V, map[int]map[string]V, error) {
	var keys []string
	for k := range m {
		if strings.Contains(k, "/") {
			keys = append(keys, k)
		}
	}
	if len(keys) == 0 {
		return m, nil, nil
	}
	sort.Strings(keys)
	plain := map[string]V{}
	for k, v := range m {
		if !strings.Contains(k, "/") {
			plain[k] = v
		}
	}
	refs := CuiLayoutInstances(*t)
	scoped := map[int]map[string]V{}
	for _, k := range keys {
		pre, local, _ := strings.Cut(k, "/")
		i, err := cuiLayoutResolveInstance(refs, pre)
		if err != nil {
			return nil, nil, fmt.Errorf("%q: %w", k, err)
		}
		if scoped[i] == nil {
			scoped[i] = map[string]V{}
		}
		scoped[i][strings.ToLower(strings.TrimPrefix(local, "@"))] = m[k]
	}
	return plain, scoped, nil
}

// cuiLayoutNearest returns the value the nearest instance (from i outward) gives local.
func cuiLayoutNearest[V any](t *CuiTree, i int, m map[int]map[string]V, local string) (V, bool) {
	for ; i > 0 && i < len(t.Instances); i = t.Instances[i].Up {
		if v, ok := m[i][local]; ok {
			return v, true
		}
	}
	var zero V
	return zero, false
}

// cuiApplyLayoutStates sets, on every instance of a screen holding one of the named states, the
// settled value (last keyframe) of each real its animation drives. A state named
// "<instance>/<state>" applies only on that instance and the instances inside it, after the
// unprefixed ones. It returns the states found (prefixed ones as "<instance>/<state>").
func cuiApplyLayoutStates(t *CuiTree, screens map[uint32]CuiScreen, want []string) ([]string, error) {
	scoped, err := cuiLayoutScope(t, want)
	if err != nil {
		return nil, fmt.Errorf("-state %w", err)
	}
	wanted := map[string]bool{}
	for _, w := range scoped {
		if w.Inst < 0 {
			wanted[strings.TrimPrefix(strings.ToLower(w.S), "@")] = true
		}
	}
	apply := func(inst CuiInstance, st CuiVisualState) {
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
	var found []string
	for _, inst := range t.Instances {
		s := screens[inst.Screen]
		for _, g := range s.StateGroups {
			for _, st := range g.States {
				if !wanted[cuiShort(st.ID)] {
					continue
				}
				found = append(found, cuiShort(st.ID))
				apply(inst, st)
			}
		}
	}
	for _, w := range scoped {
		if w.Inst < 0 {
			continue
		}
		id := strings.TrimPrefix(strings.ToLower(w.S), "@")
		for i, inst := range t.Instances {
			if !cuiLayoutUnder(t, i, w.Inst) {
				continue
			}
			for _, g := range screens[inst.Screen].StateGroups {
				for _, st := range g.States {
					if cuiShort(st.ID) != id {
						continue
					}
					found = append(found, w.Prefix+"/"+id)
					apply(inst, st)
				}
			}
		}
	}
	return found, nil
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
// <local> (all instances), and "<instance>/<local>.<prop>=<value>" only to those in that
// instance (and the instances inside it), after the unprefixed ones.
func cuiApplyLayoutSets(t *CuiTree, sets []string) error {
	scoped, err := cuiLayoutScope(t, sets)
	if err != nil {
		return fmt.Errorf("-set %w", err)
	}
	for _, w := range scoped {
		s := w.S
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
			if w.Inst >= 0 && !cuiLayoutUnder(t, t.Nodes[i].Instance, w.Inst) {
				continue
			}
			if cuiShort(t.Local(&t.Nodes[i])) == strings.ToLower(local) {
				cuiSetReal(&t.Nodes[i].Props, CuiID(prop), float32(v))
				hit = true
			}
		}
		if !hit {
			return fmt.Errorf("-set %q: no element @%s%s", s, local, cuiLayoutInInstance(w))
		}
	}
	return nil
}

// cuiLayoutInInstance names a prefixed input's instance in an error.
func cuiLayoutInInstance(w cuiLayoutScopedInput) string {
	if w.Inst < 0 {
		return ""
	}
	return " in instance " + w.Prefix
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
// to an icon quad: a weapon's UI display info sprite and sprite index), and
// "<instance>/<local>=<bitm id>:<record>" only in that instance, after the unprefixed ones.
func cuiApplyLayoutSprites(t *CuiTree, sprites []string) error {
	scoped, err := cuiLayoutScope(t, sprites)
	if err != nil {
		return fmt.Errorf("-sprite %w", err)
	}
	for _, w := range scoped {
		s := w.S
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
			if cuiShort(t.Local(nd)) != strings.ToLower(local) || w.Inst >= 0 && !cuiLayoutUnder(t, nd.Instance, w.Inst) {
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
			return fmt.Errorf("-sprite %q: no element @%s%s", s, local, cuiLayoutInInstance(w))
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
