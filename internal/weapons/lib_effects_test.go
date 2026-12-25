// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/library"
)

// TestParticleFunctionsCarriesColors: particleFunctions copies a multi-color gradient's Colors
// field through to himap.FonctionParticule field for field, alongside the single-color Color it
// already carried (port list item 12, library effect_functions.go MappingFunction.Colors).
func TestParticleFunctionsCarriesColors(t *testing.T) {
	in := map[string]library.MappingFunction{
		"tint": {Type: library.FunctionConstant, Colors: [][3]float32{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}},
	}
	out := particleFunctions(in)
	g, ok := out["tint"]
	if !ok {
		t.Fatal("tint missing")
	}
	if len(g.Colors) != 3 || g.Colors[0] != [3]float32{1, 0, 0} || g.Colors[1] != [3]float32{0, 1, 0} || g.Colors[2] != [3]float32{0, 0, 1} {
		t.Errorf("colors not carried through: %+v", g.Colors)
	}
	if g.Color != nil {
		t.Errorf("single color set when the input carries none: %+v", g.Color)
	}
}

// TestLibRenderCarriesCenterOffset: libRender copies a particle look's CenterOffset through to
// IdleRender (port list item 10, library particle_look.go ParticleLook.CenterOffset).
func TestLibRenderCarriesCenterOffset(t *testing.T) {
	w := effectWriter{written: map[string]bool{}}
	look := &library.ParticleLook{CenterOffset: [2]float32{-0.4, 0.25}}
	r, err := w.libRender(nil, look)
	if err != nil {
		t.Fatal(err)
	}
	if r.CenterOffset != [2]float32{-0.4, 0.25} {
		t.Errorf("center offset not carried through: %+v", r.CenterOffset)
	}
}

// TestLibRenderSpriteRect: libRender exports a particle's sprite rect when it is not the square
// (-1, -1, 2, 2) (the pad line dd5be119's (-0.125, -1, 0.25, 2)) and leaves it out otherwise.
func TestLibRenderSpriteRect(t *testing.T) {
	w := effectWriter{written: map[string]bool{}}
	line := [4]float32{-0.125, -1, 0.25, 2}
	r, err := w.libRender(nil, &library.ParticleLook{SpriteRect: line})
	if err != nil {
		t.Fatal(err)
	}
	if r.SpriteRect == nil || *r.SpriteRect != line {
		t.Errorf("sprite rect: %v, want %v", r.SpriteRect, line)
	}
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"spriteRect":[-0.125,-1,0.25,2]`) {
		t.Errorf("sprite rect JSON: %s", b)
	}
	for _, rect := range [][4]float32{{}, {-1, -1, 2, 2}} {
		r, err := w.libRender(nil, &library.ParticleLook{SpriteRect: rect})
		if err != nil {
			t.Fatal(err)
		}
		if r.SpriteRect != nil {
			t.Errorf("rect %v exported as %v, want omitted", rect, *r.SpriteRect)
		}
	}
}

// TestRelativeAnglesEntry: an emitter's relative direction reaches its entry unswizzled (Euler
// angles in Halo's convention, like a placement's orientation) and is left out when all six are 0
// (the Dam pool 52dcca45), so the JSON of every other emitter keeps its shape.
func TestRelativeAnglesEntry(t *testing.T) {
	if relativeAnglesOf([2][3]float32{}) != nil {
		t.Error("zero angles kept")
	}
	board := [2][3]float32{{0, 1.5707964, 0}, {}}
	if got := relativeAnglesOf(board); got == nil || *got != board {
		t.Errorf("Grad Board angles %v", got)
	}
	b, err := json.Marshal(IdleEmitter{})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "relativeAngles") {
		t.Errorf("zero angles serialized: %s", b)
	}
	b, err = json.Marshal(IdleEmitter{RelativeAngles: relativeAnglesOf(board)})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"relativeAngles":[[0,1.5707964,0],[0,0,0]]`) {
		t.Errorf("angles JSON: %s", b)
	}
}

// TestParticleCenterOffsetEntry: the emitter's particle center offset (+0x194) is always written,
// zero included, so the drawer can tell a schema-118 emitter at (0, 0) from older data.
func TestParticleCenterOffsetEntry(t *testing.T) {
	for _, c := range []struct {
		in   [2]float32
		want string
	}{{[2]float32{}, `"particleCenterOffset":[0,0]`}, {[2]float32{0, 0.3}, `"particleCenterOffset":[0,0.3]`}} {
		b, err := json.Marshal(IdleEmitter{ParticleCenterOffset: c.in})
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(b), c.want) {
			t.Errorf("%v: %s", c.in, b)
		}
	}
}

// TestAngleFadeEntry: the emitter's angle fade range and cutoff (+0xdc, +0xe0, degrees) are written
// when set and left out when 0 (the drawer reads absent as 0, the same edge-on rule).
func TestAngleFadeEntry(t *testing.T) {
	b, err := json.Marshal(IdleEmitter{})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "angleFade") {
		t.Errorf("zero angle fade written: %s", b)
	}
	b, err = json.Marshal(IdleEmitter{AngleFadeRange: 30, AngleFadeCutoff: 10})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"angleFadeRange":30,"angleFadeCutoff":10`) {
		t.Errorf("angle fade JSON: %s", b)
	}
}

// TestLibRenderCenterOffsetZeroOmitted: the zero offset (the 86.8% majority per
// particle_look.go's header) round-trips as the zero value, so IdleRender's omitempty JSON tag
// drops it as the Library's own server_effects.go does.
func TestLibRenderCenterOffsetZeroOmitted(t *testing.T) {
	w := effectWriter{written: map[string]bool{}}
	r, err := w.libRender(nil, &library.ParticleLook{})
	if err != nil {
		t.Fatal(err)
	}
	if r.CenterOffset != ([2]float32{}) {
		t.Errorf("center offset: %+v, want zero", r.CenterOffset)
	}
}

// TestEmitterMotion: the Library emitter's motion fields reach the entry in GLB axes (Live Fire's
// birds c370bea9: offset (0,10,0) to (0,-10,0), acceleration (1,-2,1.25) to (0,1,-0.5)), and an
// emitter without motion writes no new field.
func TestEmitterMotion(t *testing.T) {
	var out IdleEmitter
	emitterMotion(&out, library.ParticleEmitter{EmitterFlags: 0x08, Interpolant: [3]float32{0, 10, 0}, InterpolantEnd: [3]float32{0, -10, 0},
		AccelerationStart: [3]float32{1, -2, 1.25}, AccelerationEnd: [3]float32{0, 1, -0.5}})
	if out.EmitterFlags != 0x08 || out.EndingInterpolant == nil || *out.EndingInterpolant != [3]float32{0, 0, 10} {
		t.Errorf("flags/offset end: %+v", out)
	}
	if out.AccelerationStart == nil || *out.AccelerationStart != [3]float32{1, 1.25, 2} || *out.AccelerationEnd != [3]float32{0, -0.5, -1} {
		t.Errorf("acceleration: %v %v", out.AccelerationStart, out.AccelerationEnd)
	}
	var still IdleEmitter
	emitterMotion(&still, library.ParticleEmitter{Interpolant: [3]float32{1, 2, 3}, InterpolantEnd: [3]float32{1, 2, 3}})
	if still.EndingInterpolant != nil || still.AccelerationStart != nil || still.AccelerationEnd != nil {
		t.Errorf("no motion wrote fields: %+v", still)
	}
}

// TestEmitterMovement: a physics movement's gravity and drag reach the entry; a constant 0 and a
// block without physics write nothing.
func TestEmitterMovement(t *testing.T) {
	c := func(v float32) library.MappingFunction { return library.MappingFunction{Type: mappingConstant, Min: v, Max: v} }
	var out IdleEmitter
	emitterMovement(&out, []library.Movement{{Type: library.MovementPhysics, Parameters: []library.MovementParameter{
		{ID: library.PhysicsGravity, Function: c(1)}, {ID: library.PhysicsDrag, Function: c(2)}, {ID: 2, Function: c(0)}}}})
	if out.MovementGravity == nil || out.MovementGravity.Min != 1 || out.MovementDrag == nil || out.MovementDrag.Min != 2 || out.MovementRotationalDrag != nil {
		t.Errorf("gravity/drag: %+v %+v %+v", out.MovementGravity, out.MovementDrag, out.MovementRotationalDrag)
	}
	var zero IdleEmitter
	emitterMovement(&zero, []library.Movement{{Type: library.MovementPhysics, Parameters: []library.MovementParameter{
		{ID: library.PhysicsGravity, Function: c(0)}, {ID: library.PhysicsDrag, Function: c(0)}}}})
	emitterMovement(&zero, []library.Movement{{Type: 4}})
	if zero.MovementGravity != nil || zero.MovementDrag != nil {
		t.Errorf("zero wrote fields: %+v", zero)
	}
}

// TestEmitterInlineMovement: the emitter's own inline movements carry per-system values (Frag
// 61b3e97b system 5: gravity 0, drag 4, rotational drag 3; system 3: gravity ranged -0.2..-0.5,
// drag 2) and reach the entry with both ends of a range kept.
func TestEmitterInlineMovement(t *testing.T) {
	c := func(v float32) library.MappingFunction { return library.MappingFunction{Type: mappingConstant, Min: v, Max: v} }
	phys := func(ps ...library.MovementParameter) []library.Movement {
		return []library.Movement{{Type: library.MovementPhysics, Parameters: ps}}
	}
	var s5 IdleEmitter
	emitterMovement(&s5, phys(library.MovementParameter{ID: library.PhysicsGravity, Function: c(0)},
		library.MovementParameter{ID: library.PhysicsDrag, Function: c(4)}, library.MovementParameter{ID: library.PhysicsRotationalDrag, Function: c(3)}))
	if s5.MovementGravity != nil || s5.MovementDrag == nil || s5.MovementDrag.Min != 4 || s5.MovementRotationalDrag == nil || s5.MovementRotationalDrag.Min != 3 {
		t.Errorf("system 5: %+v %+v %+v", s5.MovementGravity, s5.MovementDrag, s5.MovementRotationalDrag)
	}
	var s3 IdleEmitter
	g := library.MappingFunction{Type: mappingConstant, Min: -0.2, Max: -0.5, Ranged: true, RangeInput: 24}
	emitterMovement(&s3, phys(library.MovementParameter{ID: library.PhysicsGravity, Function: g},
		library.MovementParameter{ID: library.PhysicsDrag, Function: c(2)}))
	if s3.MovementGravity == nil || s3.MovementGravity.Min != -0.2 || s3.MovementGravity.Max != -0.5 || !s3.MovementGravity.Ranged || s3.MovementGravity.RangeInput != 24 {
		t.Errorf("system 3 gravity: %+v", s3.MovementGravity)
	}
}

// TestEmitterOwnBlockGravity: libEntries takes gravity, drag and rotational drag from the emitter's
// own inline movement block only (the GPU update's slots 17-19, infinite-library effects-gaps.md
// "Particle gravity" section 4). The Oddball starburst c18204c9 names pmov dffed034 (gravity 1) with
// an empty own block: no gravity. Effect 0eda6192 system 0 names pmov 7b6b8e9a (1 / 2 / 0) and holds
// own 0.5 / 0 / 3: its own values. A block with gravity but no drag still gives its gravity.
// The Flag Delivery Plate's capture effect 53467df6 (systems 0, 1 and 4: its blue column, a
// billboard 2 sprite launched at 0.1 along its marker's x) names the same pmov 7b6b8e9a with an
// empty own block: no gravity and no drag, so the column keeps its launch direction. Under the
// template's 1 / 2 its live velocity turned about 77 degrees off the launch by 0.094 s.
func TestEmitterOwnBlockGravity(t *testing.T) {
	c := func(v float32) library.MappingFunction { return library.MappingFunction{Type: mappingConstant, Min: v, Max: v} }
	entry := func(em library.ParticleEmitter) IdleEmitter {
		out := effectWriter{}.libEntries(library.ParticleSystem{Emitters: []library.ParticleEmitter{em}}, IdleRender{})
		if len(out) != 1 {
			t.Fatalf("libEntries = %d entries", len(out))
		}
		return out[0].Emitter
	}
	empty := entry(library.ParticleEmitter{Movement: 0xdffed034})
	if empty.MovementGravity != nil || empty.MovementDrag != nil || empty.MovementRotationalDrag != nil {
		t.Errorf("empty own block under pmov dffed034: %+v %+v %+v", empty.MovementGravity, empty.MovementDrag, empty.MovementRotationalDrag)
	}
	plate := entry(library.ParticleEmitter{Movement: 0x7b6b8e9a})
	if plate.MovementGravity != nil || plate.MovementDrag != nil || plate.MovementRotationalDrag != nil {
		t.Errorf("53467df6 column, empty own block under pmov 7b6b8e9a: %+v %+v %+v", plate.MovementGravity, plate.MovementDrag, plate.MovementRotationalDrag)
	}
	own := entry(library.ParticleEmitter{Movement: 0x7b6b8e9a, Movements: []library.Movement{{Type: library.MovementPhysics, Parameters: []library.MovementParameter{
		{ID: library.PhysicsGravity, Function: c(0.5)}, {ID: library.PhysicsDrag, Function: c(0)}, {ID: library.PhysicsRotationalDrag, Function: c(3)}}}}})
	if own.MovementGravity == nil || own.MovementGravity.Min != 0.5 || own.MovementDrag != nil ||
		own.MovementRotationalDrag == nil || own.MovementRotationalDrag.Min != 3 {
		t.Errorf("0eda6192 system 0: %+v %+v %+v", own.MovementGravity, own.MovementDrag, own.MovementRotationalDrag)
	}
	var lone IdleEmitter
	emitterMovement(&lone, []library.Movement{{Type: library.MovementPhysics, Parameters: []library.MovementParameter{{ID: library.PhysicsGravity, Function: c(2)}}}})
	if lone.MovementGravity == nil || lone.MovementGravity.Min != 2 || lone.MovementDrag != nil {
		t.Errorf("gravity without drag: %+v %+v", lone.MovementGravity, lone.MovementDrag)
	}
}

// TestCarrierSystemEntries: a "don't render system" system whose emitter names child effects is a
// carrier; libSystems keeps it with an empty render (no look read, ctx and gm unused) and its
// emitter's entry lists the children, so the JSON carries "effects". A flagged system without
// children, or an unflagged one with children, is not a carrier.
func TestCarrierSystemEntries(t *testing.T) {
	carrier := library.ParticleSystem{Flags: systemDontRender, Particle: 0xc862e267, Location: 1,
		Emitters: []library.ParticleEmitter{{Effects: []uint32{0x187ef3ed}}}}
	if !carrierSystem(carrier) {
		t.Fatal("flagged system with children not a carrier")
	}
	if carrierSystem(library.ParticleSystem{Flags: systemDontRender, Emitters: []library.ParticleEmitter{{}}}) {
		t.Error("flagged system without children is a carrier")
	}
	if carrierSystem(library.ParticleSystem{Emitters: carrier.Emitters}) {
		t.Error("unflagged system with children is a carrier")
	}
	out, ok, err := effectWriter{}.libSystems(t.Context(), nil, "ab351e9c", carrier)
	if err != nil || !ok || len(out) != 1 {
		t.Fatalf("libSystems = %d entries, %v, %v", len(out), ok, err)
	}
	if got := out[0].Emitter.Effects; len(got) != 1 || got[0] != "187ef3ed" || out[0].Render.Shader != "" {
		t.Errorf("carrier entry effects %v, render %+v", got, out[0].Render)
	}
	b, err := json.Marshal(out[0].Emitter)
	if err != nil || !strings.Contains(string(b), `"effects":["187ef3ed"]`) {
		t.Errorf("emitter JSON %s, %v", b, err)
	}
	if b, _ := json.Marshal(IdleEmitter{}); strings.Contains(string(b), `"effects"`) {
		t.Errorf("empty effect list written: %s", b)
	}
}
