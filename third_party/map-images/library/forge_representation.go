// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, the Forge representation rule of The Library's
// docs/research/forge-objects.md, "RepresentationID to model variant" (dig M-variant, main d77cf79a).
package library

// A placed Forge object's RepresentationID selects one record of its `food` tag's Object
// Representations block (root +0x34, 92-byte records), matched by the record's Representation Name
// (+0x00); with no match (or no id) the food's Default Representation (root +0x94) is searched, then
// record 0 is taken (exe 0x14061d3fc, 0x142a5b844). The record's Object Definition (+0x24) is the
// object tag placed (0x14061d484, 0x1407d8578), and its Crate Variant (+0x04) the model variant the
// object gets; a Crate Variant of 0, or one the model lacks, falls back to the object tag's default
// model variant (root +0x70, 0x140703d88).

import (
	"fmt"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// Layout of a `food` tag's representations.
const (
	foodOffRepresentations  = 0x34
	foodRepresentationSize  = 92
	foodRepOffName          = 0x00
	foodRepOffCrateVariant  = 0x04
	foodRepOffObject        = 0x24
	foodOffDefaultRepresent = 0x94
)

// ForgeRepresentation is the food record a placed object resolves to: the object tag it places
// (and its group) and its Crate Variant (0 for none).
type ForgeRepresentation struct {
	Name         uint32
	Object       uint32
	Group        string
	CrateVariant uint32
}

// ReadForgeRepresentation resolves representation `rep` (0 or 0xffffffff for none) in the decompressed
// `food` tag `food`; ok is false when the food has no representation record.
func ReadForgeRepresentation(food []byte, rep uint32) (ForgeRepresentation, bool, error) {
	n, err := newTagNavigator(food)
	if err != nil {
		return ForgeRepresentation{}, false, fmt.Errorf("library: food: %w", err)
	}
	r, err := n.root()
	if err != nil {
		return ForgeRepresentation{}, false, fmt.Errorf("library: food: %w", err)
	}
	recs, count, err := n.records(r, foodOffRepresentations, foodRepresentationSize)
	if err != nil {
		return ForgeRepresentation{}, false, fmt.Errorf("library: food representations: %w", err)
	}
	if count == 0 {
		return ForgeRepresentation{}, false, nil
	}
	names := make([]uint32, count)
	for k := range names {
		names[k] = uint32(u32(recs, k*foodRepresentationSize+foodRepOffName))
	}
	var def uint32
	if root := n.bytes(r); len(root) >= foodOffDefaultRepresent+4 {
		def = uint32(u32(root, foodOffDefaultRepresent))
	}
	// The record choice is shared with the Forge mesh export (himap/forge_representation.go).
	k := himap.ForgeRepresentationIndex(names, rep, def)
	o := k * foodRepresentationSize
	obj, g := tagRef(recs, o+foodRepOffObject)
	return ForgeRepresentation{Name: uint32(u32(recs, o+foodRepOffName)), Object: obj, Group: g,
		CrateVariant: uint32(u32(recs, o+foodRepOffCrateVariant))}, true, nil
}

// ForgeModelVariant is the model variant a placed object gets: its name and its index in the
// object's model (`hlmt` variants). Valid is false when the object has no usable model variant (no
// model, or a name the model does not carry): the game then creates every attachment (0x1407034b4).
type ForgeModelVariant struct {
	Name  uint32
	Index int
	Valid bool
}

// ForgeObjectModelVariant resolves the model variant of object `id` (group `group`) placed with Crate
// Variant `crate`: `crate`, or the object's default model variant (root +0x70) when `crate` is 0 or
// not in the model.
func (gm *Game) ForgeObjectModelVariant(id uint32, group string, crate uint32) (ForgeModelVariant, error) {
	chain, err := gm.ObjectChain(id, group)
	if err != nil {
		return ForgeModelVariant{}, err
	}
	for _, name := range []uint32{crate, chain.NamedVariant} {
		if name == 0 {
			continue
		}
		for _, v := range chain.Variants {
			if v.Name == name {
				return ForgeModelVariant{Name: name, Index: v.Index, Valid: true}, nil
			}
		}
	}
	return ForgeModelVariant{}, nil
}
