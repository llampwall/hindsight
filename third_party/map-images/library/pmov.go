package library

// LOCAL-CHANGE (Installation 08, onyx fix/particle-speed-input): ported from infinite-library
// pmov.go (same AGPL-3.0 owner), trimmed to the reader and the physics accessor. Listed in
// third_party/README.md.
//
// The particle movement template (`pmov`): the physics an emitter's particles move by, named as a
// tag reference at the emitter's +0x3dc (particle_effects.go ParticleEmitter.Movement).
//
// LAYOUT (community definition Z-15/Halo-Infinite-Tag-Editor Tag_Structures/pmov.xml, cited, not
// vendored; sizes and offsets CONFIRMED by the Library's census of all 31 pmov tags of the
// default+Forge modules, infinite-library docs/research/pmov-decode.md "Layout"):
//
//	root (0x68)      +0x10 "template" tag reference (another pmov), +0x2c flags u16,
//	                 +0x2e/+0x2f/+0x30 collision/turbulence/global force controller index u8
//	                 (0xff none), +0x34 "movements" block, +0x48 "turbulence texture" (bitm)
//	movement (0x20)  +0x00 "type" u16 (0 physics, 1 collider, 2 swarm, 3 wind, 4 turbulence,
//	                 5 global force: INFERRED order), +0x04 "parameters" block
//	parameter (0x28) +0x00 "parameter id" u32, +0x04 four property variable bytes, +0x08 the
//	                 mapping function's data reference
//
// Physics parameter 0 is gravity and 1 drag (INFERRED names from their ranges, pmov-decode.md;
// CONFIRMED by use in the GPU update 87d4e118 as property slots p17 and p18:
// v += dt * (... - p18 * v - p17 * k * z_hat), infinite-library particle-motion.md section 4).

import "fmt"

// GroupMovement is the group of a particle movement template.
const GroupMovement = "pmov"

// MovementPhysics is the "physics" movement type (INFERRED name, pmov-decode.md).
const MovementPhysics = 0

// Physics movement parameter ids (INFERRED names; see the header). Rotational drag (2) damps the
// rotation rate each step, rate *= 1 - dt p2 (infinite-library effects-gaps.md "Particle gravity").
const (
	PhysicsGravity        = 0
	PhysicsDrag           = 1
	PhysicsRotationalDrag = 2
)

const (
	pmovRootSize      = 0x68
	pmovOffMovements  = 0x34
	pmovMovementSize  = 0x20
	pmovMovementType  = 0x00
	pmovMovementParam = 0x04
	pmovParamSize     = 0x28
	pmovParamOffID    = 0x00
	pmovParamOffVars  = 0x04
	pmovParamOffData  = 0x08
)

// MovementParameter is one parameter of a movement: its id within its movement's type and its
// decoded mapping function.
type MovementParameter struct {
	ID       uint32          `json:"id"`
	Function MappingFunction `json:"function"`
}

// Movement is one behavior block of a movement template.
type Movement struct {
	Type       int                 `json:"type"`
	Parameters []MovementParameter `json:"parameters"`
}

// MovementTemplate is a decoded `pmov`.
type MovementTemplate struct {
	ID        uint32     `json:"-"`
	Movements []Movement `json:"movements"`
}

// Physics returns the template's physics movement's gravity and drag functions; ok false when
// it has no physics movement or the movement lacks either parameter.
func (t *MovementTemplate) Physics() (gravity, drag *MappingFunction, ok bool) {
	g, d, _, ok := PhysicsTerms(t.Movements)
	return g, d, ok
}

// PhysicsTerms returns the first physics movement's gravity, drag and rotational drag functions
// (parameters 0, 1, 2; rotational drag nil when absent); ok false when there is no physics movement
// or it lacks gravity or drag. LOCAL-CHANGE (infinite-theater-3d fix/particle-near-fade).
func PhysicsTerms(moves []Movement) (gravity, drag, rotationalDrag *MappingFunction, ok bool) {
	for _, m := range moves {
		if m.Type != MovementPhysics {
			continue
		}
		for i := range m.Parameters {
			switch m.Parameters[i].ID {
			case PhysicsGravity:
				gravity = &m.Parameters[i].Function
			case PhysicsDrag:
				drag = &m.Parameters[i].Function
			case PhysicsRotationalDrag:
				rotationalDrag = &m.Parameters[i].Function
			}
		}
		return gravity, drag, rotationalDrag, gravity != nil && drag != nil
	}
	return nil, nil, nil, false
}

// ReadMovementTemplate reads the decompressed `pmov` tag `tag` (GlobalID id).
func ReadMovementTemplate(id uint32, tag []byte) (*MovementTemplate, error) {
	n, err := newTagNavigator(tag)
	if err != nil {
		return nil, fmt.Errorf("library: movement template %08x: %w", id, err)
	}
	root, err := n.root()
	if err != nil {
		return nil, fmt.Errorf("library: movement template %08x: %w", id, err)
	}
	if rb := n.bytes(root); len(rb) != pmovRootSize {
		return nil, fmt.Errorf("library: movement template %08x: root of %d bytes, %d measured", id, len(rb), pmovRootSize)
	}
	moves, err := readMovements(n, root, pmovOffMovements)
	if err != nil {
		return nil, fmt.Errorf("library: movement template %08x %w", id, err)
	}
	return &MovementTemplate{ID: id, Movements: moves}, nil
}

// readMovements reads the "movements" block at `field` of block `owner`: a pmov root's (+0x34),
// or the copy of that root inlined in an emitter (particle_effects.go emitterOffMovements).
// LOCAL-CHANGE (infinite-theater-3d fix/particle-near-fade): split out of ReadMovementTemplate so
// the emitter's inline block is read by the same code.
func readMovements(n *tagNavigator, owner, field int) ([]Movement, error) {
	moves, nm, err := n.records(owner, field, pmovMovementSize)
	if err != nil {
		return nil, fmt.Errorf("movements: %w", err)
	}
	var out []Movement
	moveBlock := n.tagBlock(owner, field)
	for m := 0; m < nm; m++ {
		rec := moves[m*pmovMovementSize : (m+1)*pmovMovementSize]
		mv := Movement{Type: int(u16(rec, pmovMovementType))}
		params, np, err := n.records(moveBlock, m*pmovMovementSize+pmovMovementParam, pmovParamSize)
		if err != nil {
			return nil, fmt.Errorf("movement %d parameters: %w", m, err)
		}
		data := n.dataFields(n.tagBlock(moveBlock, m*pmovMovementSize+pmovMovementParam))
		for p := 0; p < np; p++ {
			prec := params[p*pmovParamSize : (p+1)*pmovParamSize]
			db, ok := data[p*pmovParamSize+pmovParamOffData]
			if !ok {
				return nil, fmt.Errorf("movement %d parameter %d: no mapping data", m, p)
			}
			f, err := DecodeMappingFunction(prec[pmovParamOffVars:pmovParamOffVars+fnVariablesBytes], db)
			if err != nil {
				return nil, fmt.Errorf("movement %d parameter %d: %w", m, p, err)
			}
			mv.Parameters = append(mv.Parameters, MovementParameter{ID: uint32(u32(prec, pmovParamOffID)), Function: f})
		}
		out = append(out, mv)
	}
	return out, nil
}

// MovementTemplate reads the movement template `id`.
func (gm *Game) MovementTemplate(id uint32) (*MovementTemplate, error) {
	if grp, _, ok := gm.idx.Lookup(id); !ok || grp != GroupMovement {
		return nil, fmt.Errorf("library: %08x is not a %q tag of the modules", id, GroupMovement)
	}
	tag, err := gm.idx.Extract(id)
	if err != nil {
		return nil, fmt.Errorf("library: movement template %08x: %w", id, err)
	}
	return ReadMovementTemplate(id, tag)
}
