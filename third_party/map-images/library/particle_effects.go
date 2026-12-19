// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from The Library's particle_effects.go
// (infinite-library 85a64c2, 2026-11-22).
package library

// The particle systems of an effect (`effe`), read down to the numbers the object view simulates:
// where each system emits (a marker of the owner's model), when (its event), what its emitters do
// (shape, direction, and 28 property functions of the engine's inputs) and what each particle draws
// (particle_look.go).
//
// LAYOUT (this build; docs/SOLVED.md, "Rendering gaps", part 4, and
// mapextractor/internal/himap/census_quality_particles_gamefiles_test.go measure the emitter on all
// 17,629 systems; the field offsets inside the emitter are Installation 08's, read off the Shock
// Rifle's tags there, himap/effet_arme.go, see NOTICE.md, and checked here against the tag's own
// data reference table, census_weapon_effects_gamefiles_test.go):
//
//	root (0x88)             +0x34 death delay f32 (seconds the effect lives on once its owner is
//	                        gone), +0x5c levels of detail block
//	level (0x8c)            +0x24 camera distance range 2 x f32, +0x4a flags u16 (bit 0 non-rendering,
//	                        bit 1 events in parallel), +0x50 locations block (8 bytes: marker name
//	                        StringID), +0x64 events block
//	event (0x5c)            +0x04 flags u16 (bit 1: its particles die when the effect ends), +0x0c
//	                        delay bounds 2 x f32, +0x14 duration bounds 2 x f32, +0x20 parts block,
//	                        +0x48 particle systems block
//	part (0x8c)             +0x30 `type` tag reference (lens flares, cheap lights, generators...: not
//	                        drawn, listed)
//	particle system (0x78)  +0x04 particle (`prt3`), +0x20 location (index in the level's locations),
//	                        +0x24 coordinate system u8 (0 world, 1 local), +0x28 camera mode u8 (0
//	                        independent, 1 first person only, 2 third person only, 3 both), +0x2c flags
//	                        u32 (bit 16 off in aimed-down sight, bit 19 particles killed with the
//	                        event), +0x3c size scale f32, +0x5c emitters block
//	emitter (1448)          +0x09 flags u8, +0x70 appearance u32, +0x74 particle flags u32, +0x79
//	                        emission shape u8, +0x98 axis scale 3 x f32, +0xa4 direction 3 x f32,
//	                        +0xd4 particle billboard style u16, +0x11c and +0x128 relative
//	                        direction Euler A and B 3 x f32 each, +0x17c starting interpolant 3 x f32,
//	                        +0x3dc particle movement template (`pmov` GlobalID), and 28 property
//	                        structs (emitterProperties): 4 variable bytes, then a data field whose
//	                        bytes are a mapping function (effect_functions.go)
//
// Only the first level of detail is read: on the Shock Rifle's effects every level carries the same
// camera range and the first is the fullest (Installation 08's measurement). A system whose particle
// or property cannot be read is left out with its reason (Skipped), never guessed.

import (
	"errors"
	"fmt"
)

// Group of a particle.
const groupParticle = "prt3"

// Layout of an effect (see the header).
const (
	effeRootSize      = 0x88
	effeOffDeathDelay = 0x34
	effeOffLods       = 0x5c
	effeLodSize       = 0x8c
	effeLodOffCamera  = 0x24
	effeLodOffFlags   = 0x4a
	// effeLodOffDistance: a level's "lod distance" (f32); effeOffGlobalSizeScale: the root's "global
	// size scale" (f32). LOCAL-CHANGE (onyx, fix/oddball-fx; infinite-library oddball-effect-chain.md 12).
	effeLodOffDistance     = 0x04
	effeOffGlobalSizeScale = 0x3c
	// effeOffFlags: the root "flags" u32 (Z-15 effe.xml); effeLodOffLoopStart: the level's "lod loop
	// start event", an i16 event index (-1 none). LOCAL-CHANGE (infinite-theater-3d, onyx).
	effeOffFlags          = 0x24
	effeLodOffLoopStart   = 0x4c
	effeLodOffLocations   = 0x50
	effeLodOffEvents      = 0x64
	effeLocationSize      = 8
	effeEventSize         = 0x5c
	effeEventOffFlags     = 0x04
	effeEventOffDelay     = 0x0c
	effeEventOffDuration  = 0x14
	effeEventOffParts     = 0x20
	effeEventOffSystems   = 0x48
	effePartSize          = 0x8c
	effePartOffLocation   = 0x02
	effePartOffSecondary  = 0x04 // LOCAL-CHANGE (onyx, infinite-library particle_effects.go): i16 "secondary location (beams)", -1 none
	effePartOffFlags      = 0x06
	effePartOffCamera     = 0x09
	effePartOffType       = 0x30
	effePartOffRadiusMod  = 0x60
	effePartOffOffset     = 0x68
	// effePartOffOrientation: the part's "relative orientation" (yaw, pitch, roll, radians; Z-15
	// effe.xml, libtool tag bfcde6cd: the Oddball spark part reads (0, pi/2, 0)). LOCAL-CHANGE (onyx).
	effePartOffOrientation = 0x74
	effePartOffScalesA    = 0x80
	effePartOffScalesB    = 0x84
	effeSystemSize        = 0x78
	effeSystemOffParticle = 0x04
	effeSystemOffLocation = 0x20
	effeSystemOffCoord    = 0x24
	effeSystemOffCamera   = 0x28
	effeSystemOffFlags    = 0x2c
	effeSystemOffSize     = 0x3c
	// LOCAL-CHANGE (infinite-theater-3d, onyx nit-rain): the system record's priority, game mode,
	// accessibility type, bounding radius, camera offset and near/far fades, at the offsets the
	// Z-15 effe.xml "particle systems" field order gives (Priority u8 +0x00, game mode u8 +0x01,
	// sort bias i16 +0x02, particle ref +0x04, location +0x20, coordinate u8 +0x24, Accessibility
	// Type u8 +0x25, disposition u16 +0x26, camera mode u8 +0x28, pad 3, flags u32 +0x2c, percent
	// velocity to inherit 2 x f32 +0x30, max bounding radius +0x38, size scale +0x3c, camera offset
	// +0x40, near fade cutoff +0x44, near fade range +0x48, far fade range +0x4c, far fade cutoff
	// +0x50, Camera Distance Range Override +0x54). The order is anchored by the three offsets this
	// reader already confirms (+0x04, +0x3c, +0x54); the fields between them are INFERRED from it.
	effeSystemOffPriority      = 0x00
	effeSystemOffGameMode      = 0x01
	effeSystemOffAccessibility = 0x25
	effeSystemOffBoundRadius   = 0x38
	effeSystemOffCameraOffset  = 0x40
	effeSystemOffNearCutoff    = 0x44
	effeSystemOffNearRange     = 0x48
	effeSystemOffFarRange      = 0x4c
	effeSystemOffFarCutoff     = 0x50
	// SystemDisableNearFade: system flags bit 21, "disable near fade" (Z-15 effe.xml).
	SystemDisableNearFade = 1 << 21
	effeSystemOffEmitters = 0x5c
	EmitterSize           = 1448
	emitterOffFlags       = 0x09
	emitterOffAppearance  = 0x70
	emitterOffPartFlags   = 0x74
	emitterOffShape       = 0x79
	emitterOffAxisScale   = 0x98
	emitterOffDirection   = 0xa4
	emitterOffBillboard   = 0xd4
	emitterOffInterpolant = 0x17c
	emitterOffMovement    = 0x3dc
	// LOCAL-CHANGE (infinite-theater-3d fix/particle-near-fade): the emitter's own "particle
	// movement" struct starts at +0x3cc and is a pmov root inline (its "template" reference is the
	// +0x3dc above = +0x10, flags +0x3f8 = +0x2c); its "movements" block is +0x400 = +0x34, laid out
	// as a pmov's (pmov.go readMovements). It carries per-system values and filled runtime fields.
	emitterOffMovements = 0x400
	// LOCAL-CHANGE (infinite-theater-3d): the relative direction's two Euler triples (yaw, pitch,
	// roll, radians, Halo's object convention), A at +0x11c and B at +0x128, inside the
	// relativeDirection property struct (+0xf8); the engine blends A to B by that property's output
	// and turns the emitter's frame by the result (infinite-library docs/research/levl-effect-matrix.md,
	// exe 5da518ec 0x140787308 and 0x14048de3c).
	emitterOffRelativeA = 0x11c
	emitterOffRelativeB = 0x128
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the motion fields of infinite-library
	// docs/research/particle-motion.md (46731893) and coverage-effe-fields.md. +0x78 is Z-15's
	// "emitter flags" byte (effe-emitter-flags-decode.md; bit 0x04 "particle emitted inside shape",
	// 0x08 "override particle direction"), not the bare +0x09 byte read as Flags. A property's
	// extra vector fields sit after its runtime flags: translationalOffset's ending interpolant
	// (its starting one is emitterOffInterpolant), selfAcceleration's starting and ending
	// interpolants (the exe's vector-property evaluator 0x140787988: lerp(Start, End, t)).
	emitterOffEmitterFlags = 0x78
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the "particle tint override mode" and "particle
	// tint 2 override mode" bytes (infinite-library particle_effects.go emitterOffTintOverride, Z-15
	// effe.xml:2347): 0 None, 1 and 2 Color Override 1 and 2, 3 Team Color, 4 DWS Sun Color. Bit 4
	// of the +0x78 byte (EmitterFlags) is "use color override as tint" (multiply, not replace).
	emitterOffTintOverride   = 0x454
	emitterOffTint2Override  = 0x47c
	emitterOffInterpolantEnd = 0x188
	// LOCAL-CHANGE (infinite-theater-3d fix/oddball-fp-flame-fade): the "particle center offset"
	// (2 x f32), which the engine turns into the sprite rect's x, y (ParticleEmitter.CenterOffset).
	emitterOffCenterOffset = 0x194
	// LOCAL-CHANGE (infinite-theater-3d fix/particle-edge-fade): the "angle fade range" (+0xdc) and
	// "angle fade cutoff" (+0xe0), f32 degrees each, the edge-on fade's constants (sprite vertex
	// program 8b9fc04d L1461-L1484; infinite-library camera-distance-curve.md, 2026-12-16).
	emitterOffAngleFadeRange  = 0xdc
	emitterOffAngleFadeCutoff = 0xe0
	// LOCAL-CHANGE (infinite-theater-3d feat/emitter-child-effects): the emitter's effect list
	// TagBlock (+0xe4, 0x24 records, the effe reference at +0x04; infinite-library particle_effects.go).
	emitterOffEffects        = 0xe4
	effeEffectRecordSize     = 0x24
	effeEffectOffRef         = 0x04
	emitterOffAccelStart     = 0x394
	emitterOffAccelEnd       = 0x3a0
	// LodEventsParallel: the level's flags bit for events that start together (else in turn).
	LodEventsParallel = 1 << 1
	// effeCountMax bounds a block's record count, against a misread count.
	effeCountMax = 1 << 12
)

// LOCAL-CHANGE (infinite-theater-3d): the camera distance input's curve and ranges (infinite-library
// docs/research/camera-distance-curve.md, 7d47666f, Z-15 effe.xml).
const (
	// effeLodOffCameraCurve: the level's "Camera Distance Curve", a mapping function (variables at
	// +0x08, data field at +0x0c) ahead of its camera range.
	effeLodOffCameraCurve = 0x08
	// effeSystemOffCameraRange: a system's own camera range (2 x f32), used in place of its
	// level's when its flags set SystemCameraRangeOverride.
	effeSystemOffCameraRange = 0x54
	// SystemCameraRangeOverride: system flags bit 23, "override lod camera distance range".
	SystemCameraRangeOverride = 1 << 23
)

// EmitterProperty is one property struct of an emitter: the name the viewer reads it by and its
// offset in the emitter record (its variables there, its data field 4 bytes in).
type EmitterProperty struct {
	Name   string
	Offset int
}

// emitterProperties are the 28 property structs of an emitter in record order, named from the
// community layout (Z-15 `effe.xml`, cited, not vendored): the last three (frame index, animation
// rate, palette animation) are named from the layout's tail, the order of the others checks against
// the data reference table on every emitter of the game (census_weapon_effects_gamefiles_test.go).
var emitterProperties = []EmitterProperty{
	{"emissionRadius", 176}, {"relativeDirection", 248}, {"emissionAngle", 308}, {"translationalOffset", 344},
	{"lifespan", 412}, {"startingCount", 448}, {"maxCount", 484}, {"emissionRate", 520},
	{"emissionPerDistance", 556}, {"size", 592}, {"scale", 628}, {"scaleX", 664}, {"scaleY", 700},
	{"aspectRatio", 736}, {"rotation", 772}, {"rotationRate", 808}, {"velocity", 844},
	{"selfAcceleration", 880}, {"intensity", 1072}, {"tint", 1112}, {"tint2", 1152}, {"alpha", 1188},
	{"alpha2", 1224}, {"alphaBlackPoint", 1260}, {"alphaWhitePoint", 1296}, {"frameIndex", 1336},
	{"animationRate", 1372}, {"paletteAnimation", 1408},
}

// EmitterProperties returns the emitter's property structs, in record order.
func EmitterProperties() []EmitterProperty {
	return append([]EmitterProperty(nil), emitterProperties...)
}

// ErrNoParticles reports an effect with no readable particle system.
var ErrNoParticles = errors.New("library: effect without a readable particle system")

// ParticleEmitter is one emitter of a particle system, in Halo axes.
type ParticleEmitter struct {
	Flags         int
	Appearance    uint32
	ParticleFlags uint32
	Shape         int
	AxisScale     [3]float32
	Direction     [3]float32
	Interpolant   [3]float32
	// LOCAL-CHANGE (infinite-theater-3d, onyx): EmitterFlags (+0x78), InterpolantEnd (the
	// translational offset's ending interpolant, +0x188; Interpolant is its starting one) and the
	// self-acceleration's starting and ending interpolants (+0x394, +0x3a0), Halo axes.
	EmitterFlags      int
	InterpolantEnd    [3]float32
	AccelerationStart [3]float32
	AccelerationEnd   [3]float32
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the two tint override modes (emitterOffTintOverride).
	TintOverrideMode  int
	Tint2OverrideMode int
	Billboard         int
	// Movement is the emitter's particle movement template (`pmov`), 0 for none: read as a tag
	// reference like every other in the package (GlobalID at the tag reference's +0x08, not the
	// 8-byte header's word). The fallback for Movements (the inline struct's own copy).
	Movement uint32
	// Movements: the movements of the emitter's own inline particle movement struct
	// (emitterOffMovements), nil when it has none or it did not read. LOCAL-CHANGE
	// (infinite-theater-3d fix/particle-near-fade).
	Movements []Movement
	// RelativeAngles: the relative direction's Euler triples A and B (yaw, pitch, roll, radians).
	// LOCAL-CHANGE (infinite-theater-3d).
	RelativeAngles [2][3]float32
	// CenterOffset: the emitter's "particle center offset" (+0x194, cx, cy). LOCAL-CHANGE
	// (infinite-theater-3d fix/oddball-fp-flame-fade): the cached-constants fill 0x14082ffe8 keeps the
	// prt3's sprite rect z, w and overwrites x = -(cx + 0.5) x z, y = 2 cy - 1 from it
	// (0x140830105..0x140830185; infinite-library oddball-materials.md section 4, CONFIRMED).
	CenterOffset   [2]float32
	// AngleFadeRange and AngleFadeCutoff: the emitter's "angle fade range" (+0xdc) and "angle fade
	// cutoff" (+0xe0), degrees, read when particle appearance bit 5 ("fade when viewed edge-on") is
	// set. LOCAL-CHANGE (infinite-theater-3d fix/particle-edge-fade).
	AngleFadeRange, AngleFadeCutoff float32
	// Effects are the effects (`effe`) the emitter's list names, in record order: each particle
	// carries them. LOCAL-CHANGE (infinite-theater-3d feat/emitter-child-effects), from
	// infinite-library ParticleEmitter.Effects.
	Effects        []uint32
	Properties     map[string]MappingFunction
	propertyErrors                  []string
}

// ParticleSystem is one particle system of the effect's first level of detail.
type ParticleSystem struct {
	// Event is the rank of the event that holds it; Index its rank among the event's systems.
	Event, Index int
	// EventFlags, EventDelay and EventDuration: the event's flags, delay bounds and duration bounds
	// (seconds).
	EventFlags    int
	EventDelay    [2]float32
	EventDuration [2]float32
	// Location is the marker (StringID) it emits at.
	Location   uint32
	Coordinate int
	CameraMode int
	Flags      uint32
	SizeScale  float32
	Particle   uint32
	Emitters   []ParticleEmitter
	// CameraRange is the system's own camera range when its flags set SystemCameraRangeOverride,
	// nil otherwise (its level's applies). LOCAL-CHANGE (infinite-theater-3d).
	CameraRange *[2]float32
	// LOCAL-CHANGE (infinite-theater-3d, onyx nit-rain): Priority (0 low, 1 medium, 2 high), GameMode
	// (0 any, 1 campaign only, 2 multiplayer only), Accessibility (0 none, 1 speed lines, 2 weather),
	// BoundRadius, CameraOffset, NearFade and FarFade ({cutoff, range} each, world units), read at
	// the effeSystemOff* offsets above.
	Priority, GameMode, Accessibility int
	BoundRadius, CameraOffset         float32
	NearFade, FarFade                 [2]float32
}

// EffectPart is a part of an event (a light, a lens flare, a generator...): the tag its `type`
// names, and its event's delay and duration bounds (seconds).
type EffectPart struct {
	Event    int
	ID       uint32
	Group    string
	Delay    [2]float32
	Duration [2]float32
	Location uint32
	// SecondaryLocation is the part's "secondary location (beams)" (+0x04), 0 for none. LOCAL-CHANGE (onyx).
	SecondaryLocation uint32
	CameraMode        int
	Flags             int
	RadiusModifier    [2]float32
	Offset            [3]float32
	// Orientation is the part's relative orientation (+0x74: yaw, pitch, roll, radians, Halo's object
	// convention). LOCAL-CHANGE (onyx).
	Orientation      [3]float32
	ScalesA, ScalesB uint32
}

// ParticleEffect is what the reader takes of an effect: its first level of detail.
type ParticleEffect struct {
	ID          uint32
	DeathDelay  float32
	CameraRange [2]float32
	// CameraCurve is the level's camera distance curve: the engine's camera distance input is
	// curve(saturate((distance - min) / (max - min))) over the camera range. Nil when the level
	// carries no readable curve. LOCAL-CHANGE (infinite-theater-3d).
	CameraCurve *MappingFunction
	LodFlags    int
	// RootFlags is the root "flags" word (+0x24); LoopStartEvent the first level's "lod loop start
	// event" (+0x4c, -1 none). LOCAL-CHANGE (infinite-theater-3d, onyx): ported from infinite-library
	// particle_effects.go (a633ac63).
	RootFlags      uint32
	LoopStartEvent int
	// LodDistances and LodNonRendering are every level's lod distance and non-rendering flag (lod
	// flags bit 0), in level order; GlobalSizeScale the root's global size scale. LOCAL-CHANGE (onyx).
	LodDistances    []float32
	LodNonRendering []bool
	GlobalSizeScale float32
	Locations      []uint32
	Systems        []ParticleSystem
	Parts          []EffectPart
	// Skipped names the systems left out and why ("event 0 system 3: ...").
	Skipped []string
}

// EffectFlagForceLooping is root flags bit 6, "force looping" (Z-15 effe.xml). LOCAL-CHANGE
// (infinite-theater-3d, onyx): from infinite-library a633ac63, CONFIRMED there in the exe (the
// effect datum's looping): such an effect restarts from LoopStartEvent (event 0 when -1) when it
// ends, for as long as it lives, whoever creates it.
const EffectFlagForceLooping = 1 << 6

// ForceLooping reports whether the effect loops (EffectFlagForceLooping).
func (e *ParticleEffect) ForceLooping() bool { return e.RootFlags&EffectFlagForceLooping != 0 }

// ReadParticleEffect reads the decompressed `effe` tag `tag` (GlobalID id).
func ReadParticleEffect(id uint32, tag []byte) (*ParticleEffect, error) {
	n, err := newTagNavigator(tag)
	if err != nil {
		return nil, fmt.Errorf("library: effect %08x: %w", id, err)
	}
	root, err := n.root()
	if err != nil {
		return nil, fmt.Errorf("library: effect %08x: %w", id, err)
	}
	rb := n.bytes(root)
	if len(rb) != effeRootSize {
		return nil, fmt.Errorf("library: effect %08x: root of %d bytes, %d measured", id, len(rb), effeRootSize)
	}
	lods, nl, err := n.records(root, effeOffLods, effeLodSize)
	if err != nil || nl == 0 {
		return nil, fmt.Errorf("%w: effect %08x without a level of detail (%v)", ErrNoParticles, id, err)
	}
	out := &ParticleEffect{ID: id, DeathDelay: finite(f32At(rb, effeOffDeathDelay)),
		CameraRange: [2]float32{finite(f32At(lods, effeLodOffCamera)), finite(f32At(lods, effeLodOffCamera+4))},
		LodFlags:    int(u16(lods, effeLodOffFlags)),
		RootFlags:   uint32(u32(rb, effeOffFlags)), LoopStartEvent: int(int16(u16(lods, effeLodOffLoopStart)))}
	// Every level's lod distance (+0x04) and non-rendering flag (+0x4a bit 0), and the root's global
	// size scale (+0x3c). LOCAL-CHANGE (onyx, fix/oddball-fx): infinite-library
	// oddball-effect-chain.md 12 and 12.3 (LOD k is the highest k with d / (global size scale x the
	// effect's scale) >= its distance).
	out.GlobalSizeScale = finite(f32At(rb, effeOffGlobalSizeScale))
	for k := 0; k < nl && (k+1)*effeLodSize <= len(lods); k++ {
		rec := lods[k*effeLodSize : (k+1)*effeLodSize]
		out.LodDistances = append(out.LodDistances, finite(f32At(rec, effeLodOffDistance)))
		out.LodNonRendering = append(out.LodNonRendering, u16(rec, effeLodOffFlags)&1 != 0)
	}
	lodBlock := n.tagBlock(root, effeOffLods)
	if b, ok := n.dataFields(lodBlock)[effeLodOffCameraCurve+fnVariablesBytes]; ok {
		if f, err := DecodeMappingFunction(lods[effeLodOffCameraCurve:effeLodOffCameraCurve+fnVariablesBytes], b); err == nil {
			out.CameraCurve = &f
		}
	}
	locs, nlocs, err := n.records(lodBlock, effeLodOffLocations, effeLocationSize)
	if err != nil {
		return nil, fmt.Errorf("library: effect %08x locations: %w", id, err)
	}
	for k := 0; k < nlocs; k++ {
		out.Locations = append(out.Locations, uint32(u32(locs, k*effeLocationSize)))
	}
	events, ne, err := n.records(lodBlock, effeLodOffEvents, effeEventSize)
	if err != nil {
		return nil, fmt.Errorf("library: effect %08x events: %w", id, err)
	}
	evBlock := n.tagBlock(lodBlock, effeLodOffEvents)
	for e := 0; e < ne && e < effeCountMax; e++ {
		ev := events[e*effeEventSize:]
		if err := out.readEvent(n, evBlock, e, ev); err != nil {
			return nil, fmt.Errorf("library: effect %08x event %d: %w", id, e, err)
		}
	}
	if len(out.Systems) == 0 {
		return out, fmt.Errorf("%w: %08x (%d skipped)", ErrNoParticles, id, len(out.Skipped))
	}
	return out, nil
}

// readEvent reads the parts and particle systems of event e (record ev of block evBlock).
func (out *ParticleEffect) readEvent(n *tagNavigator, evBlock, e int, ev []byte) error {
	flags := int(u16(ev, effeEventOffFlags))
	delay := [2]float32{finite(f32At(ev, effeEventOffDelay)), finite(f32At(ev, effeEventOffDelay+4))}
	dur := [2]float32{finite(f32At(ev, effeEventOffDuration)), finite(f32At(ev, effeEventOffDuration+4))}
	parts, np, err := n.records(evBlock, e*effeEventSize+effeEventOffParts, effePartSize)
	if err != nil {
		return fmt.Errorf("parts: %w", err)
	}
	for k := 0; k < np; k++ {
		rec := k * effePartSize
		if id, g := tagRef(parts, rec+effePartOffType); id != 0 {
			f := func(o int) float32 { return finite(f32At(parts, rec+o)) }
			var location uint32
			if loc := int(int16(u16(parts, rec+effePartOffLocation))); loc >= 0 && loc < len(out.Locations) {
				location = out.Locations[loc]
			}
			var secondary uint32 // LOCAL-CHANGE (onyx): a beam's second point
			if loc := int(int16(u16(parts, rec+effePartOffSecondary))); loc >= 0 && loc < len(out.Locations) {
				secondary = out.Locations[loc]
			}
			out.Parts = append(out.Parts, EffectPart{Event: e, ID: id, Group: g, Delay: delay, Duration: dur,
				Location: location, SecondaryLocation: secondary, CameraMode: int(parts[rec+effePartOffCamera]), Flags: int(u16(parts, rec+effePartOffFlags)),
				RadiusModifier: [2]float32{f(effePartOffRadiusMod), f(effePartOffRadiusMod + 4)},
				Offset:         [3]float32{f(effePartOffOffset), f(effePartOffOffset + 4), f(effePartOffOffset + 8)},
				Orientation:    [3]float32{f(effePartOffOrientation), f(effePartOffOrientation + 4), f(effePartOffOrientation + 8)},
				ScalesA:        uint32(u32(parts, rec+effePartOffScalesA)), ScalesB: uint32(u32(parts, rec+effePartOffScalesB))})
		}
	}
	systems, ns, err := n.records(evBlock, e*effeEventSize+effeEventOffSystems, effeSystemSize)
	if err != nil {
		return fmt.Errorf("particle systems: %w", err)
	}
	sysBlock := n.tagBlock(evBlock, e*effeEventSize+effeEventOffSystems)
	for s := 0; s < ns && s < effeCountMax; s++ {
		sp, err := out.readSystem(n, sysBlock, s, systems[s*effeSystemSize:(s+1)*effeSystemSize])
		if err != nil {
			out.Skipped = append(out.Skipped, fmt.Sprintf("event %d system %d: %v", e, s, err))
			continue
		}
		sp.Event, sp.Index, sp.EventFlags, sp.EventDelay, sp.EventDuration = e, s, flags, delay, dur
		out.Systems = append(out.Systems, sp)
	}
	return nil
}

// readSystem reads system s (its record rec) of the systems block sysBlock.
func (out *ParticleEffect) readSystem(n *tagNavigator, sysBlock, s int, rec []byte) (ParticleSystem, error) {
	sp := ParticleSystem{Coordinate: int(rec[effeSystemOffCoord]), CameraMode: int(rec[effeSystemOffCamera]),
		Flags: uint32(u32(rec, effeSystemOffFlags)), SizeScale: finite(f32At(rec, effeSystemOffSize))}
	f := func(o int) float32 { return finite(f32At(rec, o)) }
	sp.Priority, sp.GameMode, sp.Accessibility = int(rec[effeSystemOffPriority]), int(rec[effeSystemOffGameMode]), int(rec[effeSystemOffAccessibility])
	sp.BoundRadius, sp.CameraOffset = f(effeSystemOffBoundRadius), f(effeSystemOffCameraOffset)
	sp.NearFade = [2]float32{f(effeSystemOffNearCutoff), f(effeSystemOffNearRange)}
	sp.FarFade = [2]float32{f(effeSystemOffFarCutoff), f(effeSystemOffFarRange)}
	if sp.Flags&SystemCameraRangeOverride != 0 {
		sp.CameraRange = &[2]float32{finite(f32At(rec, effeSystemOffCameraRange)), finite(f32At(rec, effeSystemOffCameraRange+4))}
	}
	if loc := u32(rec, effeSystemOffLocation); loc >= 0 && loc < len(out.Locations) {
		sp.Location = out.Locations[loc]
	} else {
		return sp, fmt.Errorf("location %d outside the %d locations", loc, len(out.Locations))
	}
	p, g := tagRef(rec, effeSystemOffParticle)
	if p == 0 || g != groupParticle {
		return sp, fmt.Errorf("particle reference %08x of group %q", p, g)
	}
	sp.Particle = p
	field := s*effeSystemSize + effeSystemOffEmitters
	nb := n.count(sysBlock, field)
	block := n.tagBlock(sysBlock, field)
	ems := n.bytes(block)
	if block < 0 || nb == 0 || len(ems) != nb*EmitterSize {
		return sp, fmt.Errorf("emitters: %d bytes for %d records of %d", len(ems), nb, EmitterSize)
	}
	data := n.dataFields(block)
	for k := 0; k < nb; k++ {
		em, err := readEmitter(ems[k*EmitterSize:(k+1)*EmitterSize], k*EmitterSize, data)
		if err != nil {
			return sp, fmt.Errorf("emitter %d: %w", k, err)
		}
		// LOCAL-CHANGE (infinite-theater-3d fix/particle-near-fade): the inline movements; an
		// unreadable block leaves them nil (the template stands in), never the emitter out.
		if mv, err := readMovements(n, block, k*EmitterSize+emitterOffMovements); err == nil {
			em.Movements = mv
		}
		// LOCAL-CHANGE (infinite-theater-3d feat/emitter-child-effects): the emitter's effect list,
		// ported from infinite-library readEmitter (0x24 records at +0xe4, the effe reference at
		// each record's +0x04; a record of another group is none).
		fx, nfx, err := n.records(block, k*EmitterSize+emitterOffEffects, effeEffectRecordSize)
		if err != nil {
			return sp, fmt.Errorf("emitter %d: effect list: %w", k, err)
		}
		for j := 0; j < nfx; j++ {
			if id, g := tagRef(fx, j*effeEffectRecordSize+effeEffectOffRef); id != 0 && g == groupEffect {
				em.Effects = append(em.Effects, id)
			}
		}
		sp.Emitters = append(sp.Emitters, em)
	}
	return sp, nil
}

// readEmitter reads an emitter record; base is its offset in its block, data the block's data
// fields by offset.
func readEmitter(rec []byte, base int, data map[int][]byte) (ParticleEmitter, error) {
	vec := func(o int) [3]float32 {
		return [3]float32{finite(f32At(rec, o)), finite(f32At(rec, o+4)), finite(f32At(rec, o+8))}
	}
	em := ParticleEmitter{Flags: int(rec[emitterOffFlags]), Appearance: uint32(u32(rec, emitterOffAppearance)),
		ParticleFlags: uint32(u32(rec, emitterOffPartFlags)), Shape: int(rec[emitterOffShape]),
		AxisScale: vec(emitterOffAxisScale), Direction: vec(emitterOffDirection), Interpolant: vec(emitterOffInterpolant),
		Billboard: int(u16(rec, emitterOffBillboard)), Properties: map[string]MappingFunction{},
		RelativeAngles: [2][3]float32{vec(emitterOffRelativeA), vec(emitterOffRelativeB)},
		// LOCAL-CHANGE (infinite-theater-3d, onyx): the motion fields (see emitterOffEmitterFlags).
		EmitterFlags: int(rec[emitterOffEmitterFlags]), InterpolantEnd: vec(emitterOffInterpolantEnd),
		AccelerationStart: vec(emitterOffAccelStart), AccelerationEnd: vec(emitterOffAccelEnd),
		TintOverrideMode: int(rec[emitterOffTintOverride]), Tint2OverrideMode: int(rec[emitterOffTint2Override]),
		CenterOffset: [2]float32{finite(f32At(rec, emitterOffCenterOffset)), finite(f32At(rec, emitterOffCenterOffset+4))},
		// LOCAL-CHANGE (infinite-theater-3d fix/particle-edge-fade).
		AngleFadeRange: finite(f32At(rec, emitterOffAngleFadeRange)), AngleFadeCutoff: finite(f32At(rec, emitterOffAngleFadeCutoff))}
	// The movement template is a tag reference like any other in the package (objects.go tagRef):
	// its GlobalID sits at the reference's +0x08, the header's first word (0xbcbcbcbc, a fill
	// float) at +0x00. A reference of a group other than pmov is none, not an id.
	if mv, g := tagRef(rec, emitterOffMovement); g == "pmov" {
		em.Movement = mv
	}
	for _, p := range emitterProperties {
		b, ok := data[base+p.Offset+fnVariablesBytes]
		if !ok {
			return em, fmt.Errorf("%s: no data field at +%#x", p.Name, p.Offset+fnVariablesBytes)
		}
		f, err := DecodeMappingFunction(rec[p.Offset:p.Offset+fnVariablesBytes], b)
		if err != nil {
			return em, fmt.Errorf("%s: %w", p.Name, err)
		}
		em.Properties[p.Name] = f
	}
	return em, nil
}

// dataFields returns the data fields of block `owner`: offset (from the block's start, its records
// included) -> the bytes the data reference table names for it.
func (n *tagNavigator) dataFields(owner int) map[int][]byte {
	out := map[int][]byte{}
	for _, l := range n.data[owner] {
		if b := n.bytes(l.target); b != nil {
			out[l.field] = b
		}
	}
	return out
}

// ParticleEffect reads the effect `id`.
func (gm *Game) ParticleEffect(id uint32) (*ParticleEffect, error) {
	if grp, _, ok := gm.idx.Lookup(id); !ok || grp != groupEffect {
		return nil, fmt.Errorf("library: %08x is not an %q tag of the modules", id, groupEffect)
	}
	tag, err := gm.idx.Extract(id)
	if err != nil {
		return nil, fmt.Errorf("library: effect %08x: %w", id, err)
	}
	return ReadParticleEffect(id, tag)
}
