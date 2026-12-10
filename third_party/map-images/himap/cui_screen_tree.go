// LOCAL-CHANGE (infinite-theater-3d, onyx/nit-reticles): new file, ported from the infinite-library's
// mapextractor/internal/himap (see third_party/README.md).
// Package himap — cui_screen_tree.go: a CUI screen expanded into the element tree the game
// builds from it. A screen lists its own components and the template instantiations it places
// (other screens, each under one of its components or at its root); a template's components join
// the tree under new ids, and the instantiating screen's overlay may override their values.
//
// IDS (measured 2026-11-21 on the default and Forge modules, every `cusc`): a component of a
// template instance carries, in the instantiating screen, the id `instance id XOR its id in the
// template screen`, and the XOR composes through nested instances (the ability screen `26dfe4da`
// names the HUD canvas `46a4935c7389d7bc` of `e84a6b22`, instance `462745b5ec46889d`, as
// `0083d6e99fcf5f21`; the abilities screen `ecab1ddc`, instance `42d8d4b8714439ba` of
// `26dfe4da`, names it `425b0251ee8b669b` in its overlay). Every overlay entry and component
// parent of a screen is an id of that screen's namespace; the renames of a template instance are
// ids of the template screen's own (expanded) namespace (7,905 of the 9,569 renames match there,
// none in the instantiating screen's, 1,664 nowhere: stale entries).
//
// VALUES: a component's properties are those of the overlay of the screen that defines it, then
// those of each instantiating screen's overlay for the same component, outermost last (a later
// screen overrides a property of the same kind and name). Every screen carries one overlay entry
// named "screen", id cuiScreenComponentID, for the screen itself (its data context, its layout
// mode).
//
// A `simple_subscreen_widget` names another screen through its prop_screen_reference: that screen
// is loaded at run time as its own tree, not expanded here (CuiNode.Subscreen).
package himap

import "github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"

// cuiScreenComponentID is the id of the "screen" pseudo-component of every screen's overlay.
const cuiScreenComponentID = 0xf33f83e5a806494b

// String ids the expansion reads (the murmur3 of the text; cui_screen_test.go checks each).
const (
	cuiPropScreenReference  = 0xda010216 // prop_screen_reference
	cuiResolutionWidescreen = 0xd01bb9ff // resolution_widescreen
	cuiThemeDefault         = 0x4bd15ab4 // theme_default
)

// CuiNode is one element of an expanded screen.
type CuiNode struct {
	// ID is the element's id in the top screen's namespace; Parent its parent's (0 for a root).
	ID, Parent uint64
	// Type and Name are the component's string ids (Name after the instantiating screens'
	// renames).
	Type, Name uint32
	// Screen is the GlobalID of the screen that defines the component; Instance the index in
	// CuiTree.Instances of the instance that placed it.
	Screen   uint32
	Instance int
	Order    int32
	// Props are the merged property values.
	Props CuiProperties
	// Subscreen is the screen a subscreen widget loads (0 for none).
	Subscreen uint32
}

// CuiInstance is one screen placed in the tree: the top screen (index 0, Key 0) or a template.
type CuiInstance struct {
	Screen uint32
	// Key is the XOR that maps ids of the screen's namespace to the top screen's.
	Key uint64
	// Parent is the element it is placed under (0 for the top screen's root); Up the index of the
	// instance that placed it (-1 for the top screen).
	Parent uint64
	Up     int
	Order  int32
	// Props are the merged values of the screen's "screen" pseudo-component.
	Props CuiProperties
}

// CuiTree is a screen expanded with its templates.
type CuiTree struct {
	Root      uint32
	Nodes     []CuiNode
	Instances []CuiInstance
	// Missing names template screens the lookup did not find (GlobalIDs).
	Missing []uint32
	// UnmatchedValues and UnmatchedRenames count, per screen that holds them, the overlay values
	// and template renames whose id names no element of the tree.
	UnmatchedValues, UnmatchedRenames map[uint32]int
	// Cycles counts template instantiations refused because the screen was already being
	// expanded above them.
	Cycles int
	byID   map[uint64]int
}

// Node returns the element of id `id` and whether the tree holds it.
func (t *CuiTree) Node(id uint64) (*CuiNode, bool) {
	i, ok := t.byID[id]
	if !ok {
		return nil, false
	}
	return &t.Nodes[i], true
}

// Local returns the id of element n in the namespace of the screen that defines it.
func (t *CuiTree) Local(n *CuiNode) uint64 { return n.ID ^ t.Instances[n.Instance].Key }

// Find returns the element whose id is `local` in the screen that defines it, placed through the
// chain of template screens `path` (from the top screen's template down to the defining screen;
// empty for an element of the top screen itself).
func (t *CuiTree) Find(local uint64, path ...uint32) (*CuiNode, bool) {
	for i := range t.Nodes {
		n := &t.Nodes[i]
		if t.Local(n) != local || !t.placedBy(n.Instance, path) {
			continue
		}
		return n, true
	}
	return nil, false
}

// placedBy reports whether instance i is reached from the top screen through exactly `path`.
func (t *CuiTree) placedBy(i int, path []uint32) bool {
	for k := len(path) - 1; k >= 0; k-- {
		if i <= 0 || t.Instances[i].Screen != path[k] {
			return false
		}
		i = t.Instances[i].Up
	}
	return i == 0
}

// Children returns the indices of the children of element `id` (0 for the roots), in tree order.
func (t *CuiTree) Children(id uint64) []int {
	var out []int
	for i, n := range t.Nodes {
		if n.Parent == id {
			out = append(out, i)
		}
	}
	sortByOrder(out, t.Nodes)
	return out
}

// sortByOrder sorts node indices by child order, then by position in the tree.
func sortByOrder(idx []int, nodes []CuiNode) {
	for i := 1; i < len(idx); i++ {
		for j := i; j > 0; j-- {
			a, b := nodes[idx[j-1]], nodes[idx[j]]
			if a.Order < b.Order || a.Order == b.Order && idx[j-1] < idx[j] {
				break
			}
			idx[j-1], idx[j] = idx[j], idx[j-1]
		}
	}
}

// cuiExpandDepthMax bounds template nesting.
const cuiExpandDepthMax = 32

// ExpandCuiScreen expands screen `root` with its templates; lookup returns a screen by GlobalID.
// The overlay used for each screen is CuiOverlayFor's.
func ExpandCuiScreen(root uint32, lookup func(uint32) (CuiScreen, bool)) CuiTree {
	t := CuiTree{Root: root, byID: map[uint64]int{}, UnmatchedValues: map[uint32]int{}, UnmatchedRenames: map[uint32]int{}}
	t.expand(root, 0, 0, 0, -1, lookup, map[uint32]bool{}, 0)
	for i := range t.Nodes {
		t.Nodes[i].Subscreen = subscreenOf(t.Nodes[i].Props)
	}
	return t
}

// expand places screen id (ids of its namespace XOR key) under element parent.
func (t *CuiTree) expand(id uint32, key, parent uint64, order int32, up int, lookup func(uint32) (CuiScreen, bool), open map[uint32]bool, depth int) {
	s, ok := lookup(id)
	if !ok {
		t.Missing = append(t.Missing, id)
		return
	}
	if open[id] || depth > cuiExpandDepthMax {
		t.Cycles++
		return
	}
	open[id] = true
	defer delete(open, id)
	inst := len(t.Instances)
	t.Instances = append(t.Instances, CuiInstance{Screen: id, Key: key, Parent: parent, Up: up, Order: order})
	for _, c := range s.Components {
		p := parent
		if c.ParentID != 0 {
			p = c.ParentID ^ key
		}
		t.byID[c.ID^key] = len(t.Nodes)
		t.Nodes = append(t.Nodes, CuiNode{ID: c.ID ^ key, Parent: p, Type: c.Type, Name: c.Name, Screen: id,
			Instance: inst, Order: c.ChildOrder})
	}
	for _, tp := range s.Templates {
		p := parent
		if tp.ParentID != 0 {
			p = tp.ParentID ^ key
		}
		t.expand(tp.Screen.ID, key^tp.InstanceID, p, tp.ChildOrder, inst, lookup, open, depth+1)
		for _, r := range tp.Components {
			if n, ok := t.Node(r.ID ^ key ^ tp.InstanceID); ok {
				n.Name = r.Name
			} else {
				t.UnmatchedRenames[id]++
			}
		}
	}
	if o, ok := CuiOverlayFor(s); ok {
		for _, v := range o.Components {
			if v.ID == cuiScreenComponentID {
				t.Instances[inst].Props = mergeCuiProperties(t.Instances[inst].Props, v.CuiProperties)
				continue
			}
			if n, ok := t.Node(v.ID ^ key); ok {
				n.Props = mergeCuiProperties(n.Props, v.CuiProperties)
			} else {
				t.UnmatchedValues[id]++
			}
		}
	}
}

// CuiOverlayFor returns the overlay of s a widescreen display uses: the one whose resolution is
// resolution_widescreen and theme the default (0 or theme_default), else the first.
func CuiOverlayFor(s CuiScreen) (CuiOverlay, bool) {
	for _, o := range s.Overlays {
		if o.Resolution == cuiResolutionWidescreen && (o.Theme == 0 || o.Theme == cuiThemeDefault) {
			return o, true
		}
	}
	if len(s.Overlays) == 0 {
		return CuiOverlay{}, false
	}
	return s.Overlays[0], true
}

// subscreenOf returns the screen a subscreen widget's properties load, 0 for none.
func subscreenOf(p CuiProperties) uint32 {
	for _, r := range p.TagRefs {
		if r.Name == cuiPropScreenReference && r.Value.Group == GroupeEcranCUI {
			return r.Value.ID
		}
	}
	return 0
}

// CuiID returns the string id of a CUI name: the murmur3 of its text, as the game hashes it.
func CuiID(text string) uint32 { return uint32(mapvar.LabelHash(text)) }

// Real returns the real property named `name` (its text, as "prop_width").
func (p CuiProperties) Real(name string) (float32, bool) {
	id := CuiID(name)
	for _, v := range p.Reals {
		if v.Name == id {
			return v.Value, true
		}
	}
	return 0, false
}

// Long returns the long property named `name`.
func (p CuiProperties) Long(name string) (int32, bool) {
	id := CuiID(name)
	for _, v := range p.Longs {
		if v.Name == id {
			return v.Value, true
		}
	}
	return 0, false
}

// TagRef returns the tag reference property named `name`.
func (p CuiProperties) TagRef(name string) (CuiTagRef, bool) {
	id := CuiID(name)
	for _, v := range p.TagRefs {
		if v.Name == id {
			return v.Value, true
		}
	}
	return CuiTagRef{}, false
}

// Color returns the ARGB color property named `name`.
func (p CuiProperties) Color(name string) (CuiColor, bool) {
	id := CuiID(name)
	for _, v := range p.Colors {
		if v.Name == id {
			return v, true
		}
	}
	return CuiColor{}, false
}

// mergeCuiProperties returns base with every property of over set on it: a property of the same
// kind and name is replaced, a new one appended.
func mergeCuiProperties(base, over CuiProperties) CuiProperties {
	base.Longs = mergeNamed(base.Longs, over.Longs, func(p CuiLong) uint32 { return p.Name })
	base.Reals = mergeNamed(base.Reals, over.Reals, func(p CuiReal) uint32 { return p.Name })
	base.StringIDs = mergeNamed(base.StringIDs, over.StringIDs, func(p CuiStringID) uint32 { return p.Name })
	base.ComponentPtrs = mergeNamed(base.ComponentPtrs, over.ComponentPtrs, func(p CuiComponentPtr) uint32 { return p.Name })
	base.TagRefs = mergeNamed(base.TagRefs, over.TagRefs, func(p CuiTagRefProperty) uint32 { return p.Name })
	base.Strings = mergeNamed(base.Strings, over.Strings, func(p CuiString) uint32 { return p.Name })
	base.Colors = mergeNamed(base.Colors, over.Colors, func(p CuiColor) uint32 { return p.Name })
	base.Events = append(append([]CuiEvent(nil), base.Events...), over.Events...)
	return base
}

// mergeNamed returns base with each element of over replacing the one of the same name, or
// appended; base is not modified.
func mergeNamed[T any](base, over []T, name func(T) uint32) []T {
	out := append([]T(nil), base...)
	for _, o := range over {
		replaced := false
		for i := range out {
			if name(out[i]) == name(o) {
				out[i], replaced = o, true
				break
			}
		}
		if !replaced {
			out = append(out, o)
		}
	}
	return out
}
