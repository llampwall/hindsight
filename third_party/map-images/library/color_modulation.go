// LOCAL-CHANGE (infinite-theater-3d, fix/camo-hold-cmoe): new file, ported from The Library's
// color_modulation.go (infinite-library 1f78f4cf).

package library

// A `cmoe` effect part (camo effect): a 0x58-byte root, flags at +0x10 (bit 0: the object's children
// too) and two properties of 0x20 bytes at +0x14 and +0x34, each its input StringID (+0x00), its
// range input StringID (+0x04, 0 = a random value per play) and the 24-byte data field of its
// mapping function (+0x08).
//
// The engine (CONFIRMED, HaloInfinite.exe, infinite-library 1f78f4cf, `libtool cmoe`): the effect
// part loop 0x1405827a0 (cmoe branch 0x140582ecc) evaluates property 0 as min + (max - min) x f(input)
// and writes round(255 x value) with the wearer's camo level into the object's camo record; property
// 1 only gates the write (both 0: nothing written). The draw byte 0x140527dec is
// min(trunc(255 x saturate(own amount)) + record byte, 255): ADDED to the object's own amount,
// saturating, then the glgo look curves. INFERRED: input c14aac55 is the event's age / duration.

import "fmt"

const (
	groupColorModulation = "cmoe"
	cmoeRootSize         = 0x58
	cmoeOffFlags         = 0x10
	cmoeOffProperties    = 0x14
	cmoePropertySize     = 0x20
	cmoePropertyCount    = 2
	cmoePropOffInput     = 0x00
	cmoePropOffRange     = 0x04
	cmoePropOffData      = 0x08
)

// CmoeFlagChildren is the root flag that writes the camo record to the object's children too.
const CmoeFlagChildren = 1

// ColorModulationFunction is one property of a `cmoe`: its input and range input StringIDs and its
// mapping function (decoded with zero variable bytes: the inputs are the StringIDs).
type ColorModulationFunction struct {
	Input      uint32
	RangeInput uint32
	Function   MappingFunction
}

// ColorModulation is a `cmoe` tag: its flags word and its two functions (0: the camo amount, 1: the
// write gate).
type ColorModulation struct {
	ID        uint32
	Flags     int
	Functions []ColorModulationFunction
}

// ReadColorModulation reads the decompressed `cmoe` tag `tag` (GlobalID id).
func ReadColorModulation(id uint32, tag []byte) (*ColorModulation, error) {
	n, err := newTagNavigator(tag)
	if err != nil {
		return nil, fmt.Errorf("library: cmoe %08x: %w", id, err)
	}
	r, err := n.root()
	if err != nil {
		return nil, fmt.Errorf("library: cmoe %08x: %w", id, err)
	}
	rb := n.bytes(r)
	if len(rb) != cmoeRootSize {
		return nil, fmt.Errorf("library: cmoe %08x: root of %d bytes, %d measured", id, len(rb), cmoeRootSize)
	}
	data := n.dataFields(r)
	out := &ColorModulation{ID: id, Flags: int(u16(rb, cmoeOffFlags))}
	for k := 0; k < cmoePropertyCount; k++ {
		p := cmoeOffProperties + k*cmoePropertySize
		b, ok := data[p+cmoePropOffData]
		if !ok {
			return nil, fmt.Errorf("library: cmoe %08x property %d: no data at +%#x", id, k, p+cmoePropOffData)
		}
		f, err := DecodeMappingFunction(make([]byte, fnVariablesBytes), b)
		if err != nil {
			return nil, fmt.Errorf("library: cmoe %08x property %d: %w", id, k, err)
		}
		out.Functions = append(out.Functions, ColorModulationFunction{Input: uint32(u32(rb, p+cmoePropOffInput)),
			RangeInput: uint32(u32(rb, p+cmoePropOffRange)), Function: f})
	}
	return out, nil
}
