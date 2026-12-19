// LOCAL-CHANGE (infinite-theater-3d fix/particle-near-fade): new file, tests the emitter's inline
// movement read (readMovements at emitterOffMovements) on a synthetic tag.
package library

import (
	"encoding/binary"
	"testing"
)

// TestEmitterInlineMovements: an emitter record whose inline movements block (+0x400) holds one
// physics movement with Frag 61b3e97b system 3's values (gravity ranged -0.2..-0.5 by input 24,
// drag 2, rotational drag 0) reads them, with both ends of the range kept.
func TestEmitterInlineMovements(t *testing.T) {
	em := make([]byte, EmitterSize)
	putBlockCount(em, emitterOffMovements, 1)
	mv := make([]byte, pmovMovementSize)
	binary.LittleEndian.PutUint16(mv[pmovMovementType:], MovementPhysics)
	putBlockCount(mv, pmovMovementParam, 3)
	params := make([]byte, 3*pmovParamSize)
	for p := 0; p < 3; p++ {
		binary.LittleEndian.PutUint32(params[p*pmovParamSize+pmovParamOffID:], uint32(p))
	}
	// The gravity's variables: input 0, range input 24, no modifier.
	params[pmovParamOffVars+1] = 24
	gravity := fnBytes(FunctionConstant, fnFlagRanged, 0, -0.2, -0.5, nil)
	drag := fnBytes(FunctionConstant, 0, 0, 2, 2, nil)
	rot := fnBytes(FunctionConstant, 0, 0, 0, 0, nil)
	tag := synthTagRefs([][]byte{em, mv, params, gravity, drag, rot},
		[]synthRef{{target: 3, owner: 2, field: pmovParamOffData}, {target: 4, owner: 2, field: pmovParamSize + pmovParamOffData},
			{target: 5, owner: 2, field: 2*pmovParamSize + pmovParamOffData}},
		synthStruct{typ: 1, target: 1, parent: 0, field: emitterOffMovements},
		synthStruct{typ: 1, target: 2, parent: 1, field: pmovMovementParam})
	n, err := newTagNavigator(tag)
	if err != nil {
		t.Fatal(err)
	}
	root, err := n.root()
	if err != nil {
		t.Fatal(err)
	}
	moves, err := readMovements(n, root, emitterOffMovements)
	if err != nil {
		t.Fatal(err)
	}
	g, d, r, ok := PhysicsTerms(moves)
	if !ok || r == nil {
		t.Fatalf("physics terms missing: %+v", moves)
	}
	if g.Type != FunctionConstant || !g.Ranged || g.Min != -0.2 || g.Max != -0.5 || g.RangeInput != 24 {
		t.Errorf("gravity %+v", *g)
	}
	if d.Min != 2 || r.Min != 0 {
		t.Errorf("drag %+v, rotational drag %+v", *d, *r)
	}
}
