// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package mapmesh

// forge_objects.go ports LevelUp's internal/mapmesh/forge_objets.go (AGPL-3.0, JGtm): resolving
// the Forge object catalog (JSON reference data, not shipped by this repo) into the set of
// placement keys (himap.CleObjetVariante) a variant's object layer should NOT render. Forge
// marks some object types and representations as editor-only landmarks (blockers, gameplay
// volumes, spawn and nav-mesh markers, scripting/AI aids, generic lights, FX) that the game
// itself never draws in a played match.

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

type representationCatalog struct {
	Name  int32 `json:"name_int"`
	Model int32 `json:"model"`
}

type objectCatalog struct {
	ID              int32                   `json:"id"`
	Name            string                  `json:"name"`
	DefaultVariant  int32                   `json:"default_variant"`
	Representations []representationCatalog `json:"representations"`
}

type categoryCatalog struct {
	Name          string            `json:"name"`
	SubCategories []categoryCatalog `json:"sub_categories"`
	Objects       []objectCatalog   `json:"objects"`
}

type forgeObjectCatalog struct {
	RootCategories []categoryCatalog        `json:"root_categories"`
	Objects        map[string]objectCatalog `json:"objects"`
}

type catalogKey struct{ Name, Model int32 }
type categoryVisibility struct{ Hidden, Visible bool }

// hiddenCategoryPrefixes: object categories whose model serves only as a Forge-editor landmark,
// never drawn by the game in a played match.
var hiddenCategoryPrefixes = []string{
	"Blockers", "Gameplay > Volumes", "Gameplay > Player Spawning", "Gameplay > Audio",
	"Gameplay > Nav Mesh", "Gameplay > Scripting", "Gameplay > AI", "Gameplay > Match Flow",
	"Lights > Generic Light Objects", "FX",
}

// invisibleName says whether the catalog names an object type the game never draws in a played
// match: Forge's "(Invisible)" objects (gravity lifts, kinetic launchers, gravity bouncers and
// slides, teleporters, gravity volumes, kill balls) and "Invisible Forerunner Kinetic Launcher MP".
// Their model is the editor's stand-in (pink, with arrows for the force; Jordan, Solitude's C lift,
// 2026-12-03), and most sit in categories that are otherwise drawn (Launchers / Lifts, Jump Pads,
// Gravity Slides), so the category rule alone misses them. A name-marked type is hidden whatever
// category it also appears in.
func invisibleName(name string) bool {
	return strings.Contains(name, "(Invisible)") || strings.HasPrefix(name, "Invisible ")
}

// forgeCategories is the current build's Forge browser category table (see mapref.
// DefaultForgeCategories): each object type id, in the same decimal textual form the catalog's
// flat "objects" map and the placements carry, mapped to the category paths the current game
// lists it under. The old catalog's category tree names ids from an earlier build, so its
// type-level lookup never matches a placement; this table is the current one, and an object
// hidden by any of its paths is hidden whatever the old tree says about it.
type forgeCategories map[string][]string

func categoryHidden(path string) bool {
	for _, prefix := range hiddenCategoryPrefixes {
		if path == prefix || strings.HasPrefix(path, prefix+" > ") {
			return true
		}
	}
	return false
}

// ForgeHiddenObjects resolves the Forge object catalog `data` (JSON) into the placement keys a
// variant's object layer should not render. `categories` is the current build's category table
// (mapref.DefaultForgeCategories); nil or empty keeps the lookup to the catalog's own tree.
func ForgeHiddenObjects(data []byte, categories []byte) (map[himap.CleObjetVariante]bool, error) {
	var c forgeObjectCatalog
	if err := json.Unmarshal(data, &c); err != nil {
		return nil, fmt.Errorf("forge object catalog: %w", err)
	}
	if c.RootCategories == nil || c.Objects == nil {
		return nil, fmt.Errorf("forge object catalog: missing categories or objects")
	}
	byID := forgeCategories{}
	if len(categories) > 0 {
		if err := json.Unmarshal(categories, &byID); err != nil {
			return nil, fmt.Errorf("forge category table: %w", err)
		}
	}
	reps, types, invisible := visibilityTables(c.RootCategories)
	// The representations (model and variant) the name-marked types draw: the editor's stand-in
	// itself. Another type that places one draws the same stand-in, and is hidden with it (Solitude's
	// KOTH lift is type 352792487, in no category, whose four representations are Gravity Lift
	// (Invisible)'s 4x16 to 32x16 on model 1602668972).
	standIns := map[catalogKey]bool{}
	for _, keys := range invisible {
		for _, k := range keys {
			standIns[k] = true
		}
	}
	out := map[himap.CleObjetVariante]bool{}
	for _, o := range c.Objects {
		t := types[o.ID]
		if _, ok := invisible[o.ID]; ok {
			continue
		}
		all := len(o.Representations) > 0
		for _, r := range o.Representations {
			if standIns[catalogKey{r.Name, r.Model}] {
				out[himap.CleObjetVariante{TypeID: o.ID, RepresentationID: r.Name}] = true
				continue
			}
			all = false
		}
		if all {
			out[himap.CleObjetVariante{TypeID: o.ID, SansRepresentation: true}] = true
			continue
		}
		for _, r := range o.Representations {
			v := reps[catalogKey{r.Name, r.Model}]
			if (t.Hidden || v.Hidden) && !t.Visible && !v.Visible {
				out[himap.CleObjetVariante{TypeID: o.ID, RepresentationID: r.Name}] = true
			}
		}
		if t.Hidden && !t.Visible {
			out[himap.CleObjetVariante{TypeID: o.ID, SansRepresentation: true}] = true
		}
	}
	// The name-marked types, from the category tree (the gameplay objects are listed there only,
	// not in the catalog's object table).
	for id, keys := range invisible {
		for _, k := range keys {
			out[himap.CleObjetVariante{TypeID: id, RepresentationID: k.Name}] = true
		}
		out[himap.CleObjetVariante{TypeID: id, SansRepresentation: true}] = true
	}
	// The current build's tree, over the current build's ids: an object any of whose category
	// paths the game lists under a hidden prefix is hidden, whether or not the old tree names it.
	// (The old tree's ids never match a placement, so this only ever adds.)
	for id, paths := range byID {
		hidden := false
		for _, p := range paths {
			if categoryHidden(p) {
				hidden = true
				break
			}
		}
		if !hidden {
			continue
		}
		if o, ok := c.Objects[id]; ok {
			for _, r := range o.Representations {
				out[himap.CleObjetVariante{TypeID: o.ID, RepresentationID: r.Name}] = true
			}
			if len(o.Representations) == 0 {
				out[himap.CleObjetVariante{TypeID: o.ID, SansRepresentation: true}] = true
			}
			continue
		}
		out[himap.CleObjetVariante{TypeID: int32(mustParseID(id)), SansRepresentation: true}] = true
	}
	return out, nil
}

// mustParseID parses a type id in the decimal textual form both the catalog's "objects" map and
// the category table use. Both are generated from the same source, so a malformed key here is a
// build error, not input.
func mustParseID(s string) int32 {
	n, err := strconv.ParseInt(s, 10, 32)
	if err != nil {
		panic(fmt.Sprintf("forge category table: bad type id %q: %v", s, err))
	}
	return int32(n)
}

// visibilityTables walks the catalog's category tree once, recording each object type's and
// representation's hidden/visible status (an object or representation can appear under more
// than one category, hence the separate Hidden/Visible bits rather than a single bool).
func visibilityTables(categories []categoryCatalog) (map[catalogKey]categoryVisibility, map[int32]categoryVisibility, map[int32][]catalogKey) {
	reps := map[catalogKey]categoryVisibility{}
	types := map[int32]categoryVisibility{}
	invisible := map[int32][]catalogKey{}
	mark := func(v categoryVisibility, hidden bool) categoryVisibility {
		if hidden {
			v.Hidden = true
		} else {
			v.Visible = true
		}
		return v
	}
	var visit func([]categoryCatalog, string)
	visit = func(cats []categoryCatalog, parent string) {
		for _, cat := range cats {
			path := cat.Name
			if parent != "" {
				path = parent + " > " + path
			}
			hidden := categoryHidden(path)
			for _, o := range cat.Objects {
				if invisibleName(o.Name) {
					keys := invisible[o.ID]
					for _, r := range o.Representations {
						keys = append(keys, catalogKey{r.Name, r.Model})
					}
					invisible[o.ID] = keys
				}
				types[o.ID] = mark(types[o.ID], hidden)
				for _, r := range o.Representations {
					reps[catalogKey{r.Name, r.Model}] = mark(reps[catalogKey{r.Name, r.Model}], hidden)
				}
			}
			visit(cat.SubCategories, path)
		}
	}
	visit(categories, "")
	return reps, types, invisible
}
