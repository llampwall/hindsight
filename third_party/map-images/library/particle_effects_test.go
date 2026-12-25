// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from The Library's particle_effects_test.go
// (infinite-library 85a64c2, 2026-11-22).
package library

import (
	"encoding/binary"
	"errors"
	"math"
	"reflect"
	"strings"
	"testing"
)

func putF32(b []byte, o int, v float32) { binary.LittleEndian.PutUint32(b[o:], math.Float32bits(v)) }

// synthWeaponEffects: two attachments (an idle effect scaled by a function, and a sound left out), two
// functions (one with a mapping), one barrel with one firing effect.
func synthWeaponEffects() []byte {
	root := make([]byte, weapRootSize)
	att := make([]byte, 2*weapAttachmentSize)
	putTagRef(att, weapAttachOffType, 0x1e471031, groupEffect)
	binary.LittleEndian.PutUint32(att[weapAttachOffMarker:], 0x55990be4)
	binary.LittleEndian.PutUint32(att[weapAttachOffPrimary:], HashName("fx_ready"))
	putTagRef(att, weapAttachmentSize+weapAttachOffType, 0x11111111, groupSoundLoop)
	fns := make([]byte, 2*weapFunctionSize)
	binary.LittleEndian.PutUint32(fns[weapFnOffImport:], HashName("ready"))
	putF32(fns, weapFnOffDefault, 1)
	binary.LittleEndian.PutUint32(fns[weapFnOffExport:], HashName("fx_ready"))
	binary.LittleEndian.PutUint32(fns[weapFnOffTurnOff:], HashName("fx_reloading"))
	o := weapFunctionSize
	binary.LittleEndian.PutUint32(fns[o+weapFnOffFlags:], weapFnFlagInvert)
	binary.LittleEndian.PutUint32(fns[o+weapFnOffImport:], HashName("is_reloading"))
	binary.LittleEndian.PutUint32(fns[o+weapFnOffExport:], HashName("fx_reloading"))
	barrel := make([]byte, weapBarrelSize)
	putF32(barrel, weapBarrelOffRate, 60)
	putF32(barrel, weapBarrelOffRate+4, 60)
	binary.LittleEndian.PutUint16(barrel[weapBarrelOffShots:], 3)
	binary.LittleEndian.PutUint16(barrel[weapBarrelOffShots+2:], 3)
	firing := make([]byte, weapFiringEffectSize)
	putTagRef(firing, weapFiringOffOverride, 0x136580d8, groupEffect)
	putBlockCount(root, weapOffAttachments, 2)
	putBlockCount(root, weapOffFunctions, 2)
	putBlockCount(root, weapOffBarrels, 1)
	putBlockCount(barrel, weapBarrelOffEffects, 1)
	identity := fnBytes(FunctionIdentity, 0, 0, 0, 1, nil)
	mapped := fnBytes(FunctionConstant, 0, 0, 0.5, 0.5, nil)
	return synthTagRefs([][]byte{root, att, fns, barrel, firing, identity, mapped},
		[]synthRef{{target: 5, owner: 2, field: weapFnOffMapping}, {target: 6, owner: 2, field: weapFunctionSize + weapFnOffMapping}},
		synthStruct{typ: 1, target: 1, parent: 0, field: weapOffAttachments},
		synthStruct{typ: 1, target: 2, parent: 0, field: weapOffFunctions},
		synthStruct{typ: 1, target: 3, parent: 0, field: weapOffBarrels},
		synthStruct{typ: 1, target: 4, parent: 3, field: weapBarrelOffEffects})
}

func TestReadWeaponEffects(t *testing.T) {
	w, err := ReadWeaponEffects(1, synthWeaponEffects())
	if err != nil {
		t.Fatal(err)
	}
	if len(w.Attachments) != 1 || !reflect.DeepEqual(w.Attachments[0], EffectAttachment{Effect: 0x1e471031, Marker: 0x55990be4, PrimaryScale: HashName("fx_ready")}) {
		t.Errorf("attachments %+v", w.Attachments)
	}
	if len(w.IdleAttachments()) != 1 {
		t.Errorf("idle %+v", w.IdleAttachments())
	}
	if len(w.Functions) != 2 {
		t.Fatalf("functions %+v", w.Functions)
	}
	f0, f1 := w.Functions[0], w.Functions[1]
	if f0.Import != HashName("ready") || f0.Default != 1 || f0.TurnOffWith != HashName("fx_reloading") || f0.Invert || f0.Mapping != nil {
		t.Errorf("fx_ready %+v (an identity mapping reads as none)", f0)
	}
	if !f1.Invert || f1.Mapping == nil || f1.Mapping.Type != FunctionConstant || f1.Mapping.Min != 0.5 {
		t.Errorf("fx_reloading %+v", f1)
	}
	if f := w.Firing; f == nil || f.Effect != 0x136580d8 || f.RoundsPerSecond != [2]float32{60, 60} || f.ShotsPerFire != [2]int{3, 3} {
		t.Errorf("firing %+v", w.Firing)
	}
	short := synthTag([][]byte{make([]byte, 100)})
	if _, err := ReadWeaponEffects(2, short); err == nil {
		t.Error("a root of the wrong size read")
	}
}

// synthEffect: one level with two locations, one event of two systems. System 0 has one emitter
// whose 28 properties are constants (the k-th from k) but alpha, a two-piece multi-spline; system 1
// names a location the level does not have.
func synthEffect() []byte {
	root := make([]byte, effeRootSize)
	putF32(root, effeOffDeathDelay, 0.5)
	putBlockCount(root, effeOffLods, 1)
	lod := make([]byte, effeLodSize)
	putF32(lod, effeLodOffCamera, 1)
	putF32(lod, effeLodOffCamera+4, 120)
	binary.LittleEndian.PutUint16(lod[effeLodOffFlags:], LodEventsParallel)
	putBlockCount(lod, effeLodOffLocations, 2)
	putBlockCount(lod, effeLodOffEvents, 1)
	locs := make([]byte, 2*effeLocationSize)
	binary.LittleEndian.PutUint32(locs, 0xaaaa0001)
	binary.LittleEndian.PutUint32(locs[effeLocationSize:], 0xaaaa0002)
	ev := make([]byte, effeEventSize)
	binary.LittleEndian.PutUint16(ev[effeEventOffFlags:], 2)
	putF32(ev, effeEventOffDuration, 1)
	putF32(ev, effeEventOffDuration+4, 1)
	putBlockCount(ev, effeEventOffSystems, 2)
	putBlockCount(ev, effeEventOffParts, 1)
	part := make([]byte, effePartSize)
	putTagRef(part, effePartOffType, 0x22222222, "gldf")
	binary.LittleEndian.PutUint16(part[effePartOffLocation:], 1)
	binary.LittleEndian.PutUint16(part[effePartOffSecondary:], 0) // LOCAL-CHANGE (onyx): the secondary location, index 0
	binary.LittleEndian.PutUint16(part[effePartOffFlags:], 2)
	part[effePartOffCamera] = 2
	putF32(part, effePartOffRadiusMod, 1)
	putF32(part, effePartOffRadiusMod+4, 2)
	putF32(part, effePartOffOffset, 0.5)
	putF32(part, effePartOffOrientation+4, 1.5707964) // LOCAL-CHANGE (onyx): the part's relative orientation (pitch)
	binary.LittleEndian.PutUint32(part[effePartOffScalesA:], 32)
	binary.LittleEndian.PutUint32(part[effePartOffScalesB:], 64)
	sys := make([]byte, 2*effeSystemSize)
	putTagRef(sys, effeSystemOffParticle, 0xc2c1d7da, groupParticle)
	binary.LittleEndian.PutUint32(sys[effeSystemOffLocation:], 1)
	sys[effeSystemOffCoord], sys[effeSystemOffCamera] = 1, 2
	binary.LittleEndian.PutUint32(sys[effeSystemOffFlags:], 1<<19)
	putF32(sys, effeSystemOffSize, 1.5)
	// LOCAL-CHANGE (onyx nit-rain): 41fb083d system 1's priority, bounding radius and fades.
	sys[effeSystemOffPriority], sys[effeSystemOffAccessibility] = 1, 2
	putF32(sys, effeSystemOffBoundRadius, 30)
	putF32(sys, effeSystemOffNearCutoff, 0.2)
	putF32(sys, effeSystemOffNearRange, 1)
	putF32(sys, effeSystemOffFarRange, 0.0001)
	putF32(sys, effeSystemOffFarCutoff, 10000)
	putBlockCount(sys, effeSystemOffEmitters, 1)
	putTagRef(sys, effeSystemSize+effeSystemOffParticle, 0xc2c1d7db, groupParticle)
	binary.LittleEndian.PutUint32(sys[effeSystemSize+effeSystemOffLocation:], 5)
	em := make([]byte, EmitterSize)
	em[emitterOffShape] = 10
	binary.LittleEndian.PutUint16(em[emitterOffBillboard:], 3)
	putF32(em, emitterOffAxisScale, 0.045)
	putF32(em, emitterOffDirection, 1)
	putTagRef(em, emitterOffMovement, 0xdffed034, "pmov")
	// The Grad Board's (45fbed43) relative direction A, and a B for the second triple.
	putF32(em, emitterOffRelativeA+4, 1.5707964)
	putF32(em, emitterOffRelativeB+8, -0.5)
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the motion fields (Live Fire's birds c370bea9).
	em[emitterOffEmitterFlags] = 0x08
	putF32(em, emitterOffInterpolant+4, 10)
	putF32(em, emitterOffInterpolantEnd+4, -10)
	putF32(em, emitterOffAccelStart, 1)
	putF32(em, emitterOffAccelStart+4, -2)
	putF32(em, emitterOffAccelStart+8, 1.25)
	putF32(em, emitterOffAccelEnd+4, 1)
	putF32(em, emitterOffAccelEnd+8, -0.5)
	// LOCAL-CHANGE (infinite-theater-3d feat/emitter-child-effects): the effect list, the Spike
	// carrier's child 187ef3ed and a record of another group (none).
	fx := make([]byte, 2*effeEffectRecordSize)
	putTagRef(fx, effeEffectOffRef, 0x187ef3ed, groupEffect)
	putTagRef(fx, effeEffectRecordSize+effeEffectOffRef, 0x5f5f5f5f, "jpt!")
	putBlockCount(em, emitterOffEffects, 2)
	blocks := [][]byte{root, lod, locs, ev, sys, em, part, fx}
	var refs []synthRef
	for k, p := range emitterProperties {
		em[p.Offset+fnVariablesInput] = byte(k % 15)
		f := fnBytes(FunctionConstant, 0, 0, float32(k), float32(k), nil)
		if p.Name == "alpha" {
			f = fnBytes(FunctionMultiSpline, 0, 0, 1, 0, words(2, 0, float32(0.9), float32(0), float32(0), 1, float32(math.MaxFloat32), float32(9.8), float32(-8.8)))
		}
		refs = append(refs, synthRef{target: len(blocks), owner: 5, field: p.Offset + fnVariablesBytes})
		blocks = append(blocks, f)
	}
	return synthTagRefs(blocks, refs,
		synthStruct{typ: 1, target: 1, parent: 0, field: effeOffLods},
		synthStruct{typ: 1, target: 2, parent: 1, field: effeLodOffLocations},
		synthStruct{typ: 1, target: 3, parent: 1, field: effeLodOffEvents},
		synthStruct{typ: 1, target: 6, parent: 3, field: effeEventOffParts},
		synthStruct{typ: 1, target: 4, parent: 3, field: effeEventOffSystems},
		synthStruct{typ: 1, target: 5, parent: 4, field: effeSystemOffEmitters},
		synthStruct{typ: 1, target: 7, parent: 5, field: emitterOffEffects})
}

func TestReadParticleEffect(t *testing.T) {
	e, err := ReadParticleEffect(7, synthEffect())
	if err != nil {
		t.Fatal(err)
	}
	if e.DeathDelay != 0.5 || e.CameraRange != [2]float32{1, 120} || e.LodFlags != LodEventsParallel || len(e.Locations) != 2 {
		t.Errorf("effect %+v", e)
	}
	if len(e.Parts) != 1 || e.Parts[0] != (EffectPart{Event: 0, ID: 0x22222222, Group: "gldf", Duration: [2]float32{1, 1}, Location: 0xaaaa0002, SecondaryLocation: 0xaaaa0001, CameraMode: 2, Flags: 2, RadiusModifier: [2]float32{1, 2}, Offset: [3]float32{0.5, 0, 0}, Orientation: [3]float32{0, 1.5707964, 0}, ScalesA: 32, ScalesB: 64}) {
		t.Errorf("parts %+v", e.Parts)
	}
	if len(e.Systems) != 1 || len(e.Skipped) != 1 || !strings.Contains(e.Skipped[0], "location 5") {
		t.Fatalf("systems %d, skipped %v", len(e.Systems), e.Skipped)
	}
	s := e.Systems[0]
	if s.Particle != 0xc2c1d7da || s.Location != 0xaaaa0002 || s.Coordinate != 1 || s.CameraMode != 2 || s.Flags != 1<<19 ||
		s.SizeScale != 1.5 || s.EventFlags != 2 || s.EventDuration != [2]float32{1, 1} || len(s.Emitters) != 1 {
		t.Errorf("system %+v", s)
	}
	if s.Priority != 1 || s.Accessibility != 2 || s.BoundRadius != 30 || s.NearFade != [2]float32{0.2, 1} || s.FarFade != [2]float32{10000, 0.0001} {
		t.Errorf("system priority, radius and fades %+v", s)
	}
	em := s.Emitters[0]
	if em.Shape != 10 || em.Billboard != 3 || em.AxisScale != [3]float32{0.045, 0, 0} || em.Direction != [3]float32{1, 0, 0} ||
		em.Movement != 0xdffed034 || em.RelativeAngles != [2][3]float32{{0, 1.5707964, 0}, {0, 0, -0.5}} {
		t.Errorf("emitter %+v", em)
	}
	if em.EmitterFlags != 0x08 || em.Interpolant != [3]float32{0, 10, 0} || em.InterpolantEnd != [3]float32{0, -10, 0} ||
		em.AccelerationStart != [3]float32{1, -2, 1.25} || em.AccelerationEnd != [3]float32{0, 1, -0.5} {
		t.Errorf("emitter motion fields %+v", em)
	}
	if len(em.Effects) != 1 || em.Effects[0] != 0x187ef3ed {
		t.Errorf("emitter effects %08x", em.Effects)
	}
	for k, p := range emitterProperties {
		f, ok := em.Properties[p.Name]
		switch {
		case !ok:
			t.Errorf("%s missing", p.Name)
		case f.Input != k%15:
			t.Errorf("%s input %d", p.Name, f.Input)
		case p.Name == "alpha" && (f.Type != FunctionMultiSpline || len(f.Curves[0]) != 2 || f.Curves[0][1].Coefs[0] != 9.8):
			t.Errorf("alpha %+v", f)
		case p.Name != "alpha" && f.Min != float32(k):
			t.Errorf("%s = %+v", p.Name, f)
		}
	}
}

func TestReadParticleEffectRefusals(t *testing.T) {
	if _, err := ReadParticleEffect(1, synthTag([][]byte{make([]byte, effeRootSize)})); !errors.Is(err, ErrNoParticles) {
		t.Errorf("no level: %v", err)
	}
	if _, err := ReadParticleEffect(1, synthTag([][]byte{make([]byte, 0x40)})); err == nil {
		t.Error("a root of the wrong size read")
	}
}

// synthParticle: a sprite particle on the billboard shader with its three textures and constants;
// slot changes the first texture's slot.
func synthParticle(shader uint32, slot int) []byte {
	root := make([]byte, prt3RootSize)
	putTagRef(root, prt3OffShader, shader, groupShader)
	root[prt3OffBlend] = 9
	putBlockCount(root, prt3OffPostprocess, 1)
	post := make([]byte, prt3PostSize)
	post[prt3PostOffBlend] = 9
	putBlockCount(post, prt3PostOffTextures, 3)
	putBlockCount(post, prt3PostOffConsts, 13)
	tex := make([]byte, 3*prt3TextureSize)
	for k, s := range []int{slot, 96, 160} {
		putTagRef(tex, k*prt3TextureSize, 0xb0000000+uint32(k), groupBitmap)
		binary.LittleEndian.PutUint16(tex[k*prt3TextureSize+prt3TextureOffSlot:], uint16(s))
	}
	consts := make([]byte, 13*prt3ConstantSize)
	binary.LittleEndian.PutUint32(consts[44:], 4) // baseTexture_texture_frameCount
	putF32(consts, 48, 0.25)                      // baseTexture_texture_transform.x
	putF32(consts, 192, 0.1)                      // DepthFadeRange
	return synthTag([][]byte{root, post, tex, consts},
		synthStruct{typ: 1, target: 1, parent: 0, field: prt3OffPostprocess},
		synthStruct{typ: 1, target: 2, parent: 1, field: prt3PostOffTextures},
		synthStruct{typ: 1, target: 3, parent: 1, field: prt3PostOffConsts})
}

func TestReadParticleLook(t *testing.T) {
	l, err := ReadParticleLook(3, synthParticle(0x9b1c511e, 36), nil)
	if err != nil {
		t.Fatal(err)
	}
	if l.Program != ProgramSprite || l.Blend != 9 || l.RootBlend != 9 || len(l.Textures) != 3 || l.Textures[0] != (ParticleTexture{"baseTexture", 0xb0000000}) ||
		l.Textures[2].Name != "paletteTexture" || l.Model != 0 {
		t.Errorf("look %+v", l)
	}
	if c := l.Constants; c["baseTexture_texture_frameCount"][0] != 4 || len(c["baseTexture_texture_transform"]) != 4 ||
		c["baseTexture_texture_transform"][0] != 0.25 || math.Abs(c["DepthFadeRange"][0]-0.1) > 1e-6 {
		t.Errorf("constants %v", c)
	}
	if _, err := ReadParticleLook(3, synthParticle(0x9b1c511e, 40), nil); err == nil || !strings.Contains(err.Error(), "slot 40") {
		t.Errorf("texture at the wrong slot: %v", err)
	}
	if l, err := ReadParticleLook(3, synthParticle(0x12345678, 36), nil); !errors.Is(err, ErrShaderNotLaidOut) || l == nil || l.Shader != 0x12345678 {
		t.Errorf("unknown shader: %v", err)
	}
}

// synthParticleCenterOffset: synthParticle's own layout with the root's +0x18 center offset set to
// (cx, cy) instead of left zeroed (ported from infinite-library particle_effects_test.go).
func synthParticleCenterOffset(shader uint32, slot int, cx, cy float32) []byte {
	root := make([]byte, prt3RootSize)
	putTagRef(root, prt3OffShader, shader, groupShader)
	root[prt3OffBlend] = 9
	putF32(root, prt3OffCenterOffset, cx)
	putF32(root, prt3OffCenterOffset+4, cy)
	putBlockCount(root, prt3OffPostprocess, 1)
	post := make([]byte, prt3PostSize)
	post[prt3PostOffBlend] = 9
	putBlockCount(post, prt3PostOffTextures, 3)
	putBlockCount(post, prt3PostOffConsts, 13)
	tex := make([]byte, 3*prt3TextureSize)
	for k, s := range []int{slot, 96, 160} {
		putTagRef(tex, k*prt3TextureSize, 0xb0000000+uint32(k), groupBitmap)
		binary.LittleEndian.PutUint16(tex[k*prt3TextureSize+prt3TextureOffSlot:], uint16(s))
	}
	consts := make([]byte, 13*prt3ConstantSize)
	binary.LittleEndian.PutUint32(consts[44:], 4) // baseTexture_texture_frameCount
	putF32(consts, 48, 0.25)                      // baseTexture_texture_transform.x
	putF32(consts, 192, 0.1)                      // DepthFadeRange
	return synthTag([][]byte{root, post, tex, consts},
		synthStruct{typ: 1, target: 1, parent: 0, field: prt3OffPostprocess},
		synthStruct{typ: 1, target: 2, parent: 1, field: prt3PostOffTextures},
		synthStruct{typ: 1, target: 3, parent: 1, field: prt3PostOffConsts})
}

// TestReadParticleLookCenterOffset: the root's +0x18 two-f32 field decodes as
// ParticleLook.CenterOffset; a particle that never sets it (synthParticle's zeroed root) reads
// {0, 0}, one that does reads it back exactly (port list item 10).
func TestReadParticleLookCenterOffset(t *testing.T) {
	if l, err := ReadParticleLook(3, synthParticle(0x9b1c511e, 36), nil); err != nil || l.CenterOffset != [2]float32{0, 0} {
		t.Errorf("default root: offset %+v, err %v", l, err)
	}
	l, err := ReadParticleLook(3, synthParticleCenterOffset(0x9b1c511e, 36, -0.4, 0.25), nil)
	if err != nil {
		t.Fatal(err)
	}
	if l.CenterOffset != [2]float32{-0.4, 0.25} {
		t.Errorf("center offset %+v", l.CenterOffset)
	}
}

// synthParticleSprite: synthParticle's own layout plus one "runtime m_sprite" record (root +0xc0)
// holding `rect`.
func synthParticleSprite(shader uint32, slot int, rect [4]float32) []byte {
	root := make([]byte, prt3RootSize)
	putTagRef(root, prt3OffShader, shader, groupShader)
	root[prt3OffBlend] = 9
	putBlockCount(root, prt3OffPostprocess, 1)
	putBlockCount(root, prt3OffSprites, 1)
	post := make([]byte, prt3PostSize)
	post[prt3PostOffBlend] = 9
	putBlockCount(post, prt3PostOffTextures, 3)
	putBlockCount(post, prt3PostOffConsts, 13)
	tex := make([]byte, 3*prt3TextureSize)
	for k, s := range []int{slot, 96, 160} {
		putTagRef(tex, k*prt3TextureSize, 0xb0000000+uint32(k), groupBitmap)
		binary.LittleEndian.PutUint16(tex[k*prt3TextureSize+prt3TextureOffSlot:], uint16(s))
	}
	consts := make([]byte, 13*prt3ConstantSize)
	sprite := make([]byte, prt3SpriteSize)
	for k, v := range rect {
		putF32(sprite, 4*k, v)
	}
	return synthTag([][]byte{root, post, tex, consts, sprite},
		synthStruct{typ: 1, target: 1, parent: 0, field: prt3OffPostprocess},
		synthStruct{typ: 1, target: 2, parent: 1, field: prt3PostOffTextures},
		synthStruct{typ: 1, target: 3, parent: 1, field: prt3PostOffConsts},
		synthStruct{typ: 1, target: 4, parent: 0, field: prt3OffSprites})
}

// TestReadParticleLookSpriteRect: the root's "runtime m_sprite" record decodes as
// ParticleLook.SpriteRect (the pad line dd5be119's (-0.125, -1, 0.25, 2)); a particle without the
// block reads zero.
func TestReadParticleLookSpriteRect(t *testing.T) {
	if l, err := ReadParticleLook(3, synthParticle(0x9b1c511e, 36), nil); err != nil || l.SpriteRect != [4]float32{} {
		t.Errorf("no sprite block: %+v, err %v", l, err)
	}
	want := [4]float32{-0.125, -1, 0.25, 2}
	l, err := ReadParticleLook(3, synthParticleSprite(0x9b1c511e, 36, want), nil)
	if err != nil {
		t.Fatal(err)
	}
	if l.SpriteRect != want {
		t.Errorf("sprite rect %+v, want %+v", l.SpriteRect, want)
	}
}

// TestReadParticleLookDeclared: a shader the reader does not hold is laid out from the parameters
// it declares when its textures are a program's.
func TestReadParticleLookDeclared(t *testing.T) {
	declared := map[uint32]int{
		ShaderConstantHash("baseTexture_texture_textureIndex"):    36,
		ShaderConstantHash("alphaMap_texture_textureIndex"):       96,
		ShaderConstantHash("paletteTexture_texture_textureIndex"): 160,
		ShaderConstantHash("baseTexture_texture_frameCount"):      44,
	}
	l, err := ReadParticleLook(3, synthParticle(0x12345678, 36), declared)
	if err != nil {
		t.Fatal(err)
	}
	if !l.Derived || l.Program != ProgramSprite || len(l.Textures) != 3 || l.Textures[1].Name != "alphaMap" ||
		l.Constants["baseTexture_texture_frameCount"][0] != 4 || len(l.Constants) != len(declared) {
		t.Errorf("look %+v", l)
	}
	// A texture at a slot no program's texture name is declared at.
	delete(declared, ShaderConstantHash("alphaMap_texture_textureIndex"))
	if _, err := ReadParticleLook(3, synthParticle(0x12345678, 36), declared); !errors.Is(err, ErrShaderNotLaidOut) {
		t.Errorf("unnamed texture: %v", err)
	}
	// Two textures named, a set no program draws.
	declared[ShaderConstantHash("oflowmap_texture_textureIndex")] = 96
	declared[ShaderConstantHash("uvDistortionMap_texture_textureIndex")] = 160
	delete(declared, ShaderConstantHash("paletteTexture_texture_textureIndex"))
	if _, err := ReadParticleLook(3, synthParticle(0x12345678, 36), declared); !errors.Is(err, ErrShaderNotLaidOut) {
		t.Errorf("no program's textures: %v", err)
	}
}

// TestReadParticleLookFlowCores (LOCAL-CHANGE, fix/oddball-fp-flame-fade): the Oddball flame
// shader c8fefad4 carries its flow constants from its declared bytes (flowCores); a derived shader
// outside flowCores does not.
func TestReadParticleLookFlowCores(t *testing.T) {
	declared := map[uint32]int{
		ShaderConstantHash("baseTexture_texture_textureIndex"):    36,
		ShaderConstantHash("alphaMap_texture_textureIndex"):       96,
		ShaderConstantHash("paletteTexture_texture_textureIndex"): 160,
		ShaderConstantHash("baseTexture_texture_frameCount"):      44,
		ShaderConstantHash("oflowmap_texture_frameCount"):         180,
		ShaderConstantHash("oflowLooped"):                         188,
		ShaderConstantHash("flowAffectsAlpha"):                    196,
		ShaderConstantHash("flowStrength"):                        200,
	}
	tag := synthParticle(0xc8fefad4, 36)
	l, err := ReadParticleLook(3, tag, declared)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"oflowmap_texture_frameCount", "oflowLooped", "flowAffectsAlpha", "flowStrength"} {
		if _, ok := l.Constants[name]; !ok {
			t.Errorf("c8fefad4: %s not carried (%v)", name, l.Constants)
		}
	}
	// synthParticle writes 0.1 at byte 192..; byte 200 reads 0 there, 44 reads 4.
	if l.Constants["flowStrength"][0] != 0 || l.Constants["baseTexture_texture_frameCount"][0] != 4 {
		t.Errorf("values %v", l.Constants)
	}
	other, err := ReadParticleLook(3, synthParticle(0x12345678, 36), declared)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := other.Constants["flowStrength"]; ok {
		t.Errorf("12345678 is not a flow core: %v", other.Constants)
	}
}

// TestReadParticleLookTransformRegister: a derived shader that declares no <name>_texture_transform
// (bf9d915f) takes each texture's UV transform from the register its record names, as Live Fire's
// Grad Board ID column 4405f6e1 carries them (`libtool tag 4405f6e1`: baseTexture f5a0c214 at
// register 6 = (0.25, 1, 0.75, 0), alphaMap cb549005 at register 10 = (1, 2.5, 0, 0)); a record
// naming 0xffff gets none. LOCAL-CHANGE (onyx fix/grad-board).
func TestReadParticleLookTransformRegister(t *testing.T) {
	root := make([]byte, prt3RootSize)
	putTagRef(root, prt3OffShader, 0xbf9d915f, groupShader)
	root[prt3OffBlend] = 9
	putBlockCount(root, prt3OffPostprocess, 1)
	post := make([]byte, prt3PostSize)
	post[prt3PostOffBlend] = 9
	putBlockCount(post, prt3PostOffTextures, 2)
	putBlockCount(post, prt3PostOffConsts, 15)
	tex := make([]byte, 2*prt3TextureSize)
	declared := map[uint32]int{}
	for k, r := range []struct {
		name      string
		slot, reg int
	}{{"baseTexture", 84, 6}, {"alphaMap", 148, 10}} {
		putTagRef(tex, k*prt3TextureSize, 0xb0000000+uint32(k), groupBitmap)
		binary.LittleEndian.PutUint16(tex[k*prt3TextureSize+prt3TextureOffSlot:], uint16(r.slot))
		binary.LittleEndian.PutUint16(tex[k*prt3TextureSize+prt3TextureOffTransform:], uint16(r.reg))
		declared[ShaderConstantHash(r.name+"_texture_textureIndex")] = r.slot
	}
	consts := make([]byte, 15*prt3ConstantSize)
	for i, v := range []float32{0.25, 1, 0.75, 0} {
		putF32(consts, 6*prt3ConstantSize+4*i, v)
	}
	for i, v := range []float32{1, 2.5, 0, 0} {
		putF32(consts, 10*prt3ConstantSize+4*i, v)
	}
	build := func() []byte {
		return synthTag([][]byte{root, post, tex, consts},
			synthStruct{typ: 1, target: 1, parent: 0, field: prt3OffPostprocess},
			synthStruct{typ: 1, target: 2, parent: 1, field: prt3PostOffTextures},
			synthStruct{typ: 1, target: 3, parent: 1, field: prt3PostOffConsts})
	}
	l, err := ReadParticleLook(3, build(), declared)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][]float64{"baseTexture_texture_transform": {0.25, 1, 0.75, 0}, "alphaMap_texture_transform": {1, 2.5, 0, 0}}
	for name, w := range want {
		got := l.Constants[name]
		if len(got) != 4 || got[0] != w[0] || got[1] != w[1] || got[2] != w[2] || got[3] != w[3] {
			t.Errorf("%s = %v, want %v", name, got, w)
		}
	}
	binary.LittleEndian.PutUint16(tex[prt3TextureSize+prt3TextureOffTransform:], 0xffff)
	if l, err := ReadParticleLook(3, build(), declared); err != nil || l.Constants["alphaMap_texture_transform"] != nil {
		t.Errorf("no transform register: %v, err %v", l.Constants, err)
	}
}

// synthParticleSubset: an unlaid-out shader binding only `names` of the sprite program's textures
// (docs/SOLVED.md "Particle effects" part 4: 881b405d's family, e478aa64 base only, 4391da18 base
// and palette, e2ec040c base and alpha).
func synthParticleSubset(shader uint32, names []string) ([]byte, map[uint32]int) {
	root := make([]byte, prt3RootSize)
	putTagRef(root, prt3OffShader, shader, groupShader)
	root[prt3OffBlend] = 9
	putBlockCount(root, prt3OffPostprocess, 1)
	post := make([]byte, prt3PostSize)
	post[prt3PostOffBlend] = 9
	putBlockCount(post, prt3PostOffTextures, len(names))
	putBlockCount(post, prt3PostOffConsts, 13)
	tex := make([]byte, len(names)*prt3TextureSize)
	declared := map[uint32]int{}
	for k, name := range names {
		slot := 36 + 60*k
		putTagRef(tex, k*prt3TextureSize, 0xb0000000+uint32(k), groupBitmap)
		binary.LittleEndian.PutUint16(tex[k*prt3TextureSize+prt3TextureOffSlot:], uint16(slot))
		declared[ShaderConstantHash(name+"_texture_textureIndex")] = slot
	}
	consts := make([]byte, 13*prt3ConstantSize)
	tag := synthTag([][]byte{root, post, tex, consts},
		synthStruct{typ: 1, target: 1, parent: 0, field: prt3OffPostprocess},
		synthStruct{typ: 1, target: 2, parent: 1, field: prt3PostOffTextures},
		synthStruct{typ: 1, target: 3, parent: 1, field: prt3PostOffConsts})
	return tag, declared
}

// TestReadParticleLookDerivedSubset: a shader that binds only some of the sprite program's textures
// (base only, base and palette, base and alpha) is laid out as the sprite program with the absent
// textures left out, never guessed; one bound at a slot none of the three programs' textures use at
// all is not.
func TestReadParticleLookDerivedSubset(t *testing.T) {
	for _, names := range [][]string{{"baseTexture"}, {"baseTexture", "paletteTexture"}, {"baseTexture", "alphaMap"}} {
		tag, declared := synthParticleSubset(0x12345678, names)
		l, err := ReadParticleLook(3, tag, declared)
		if err != nil {
			t.Fatalf("%v: %v", names, err)
		}
		if !l.Derived || l.Program != ProgramSprite || len(l.Textures) != len(names) {
			t.Errorf("%v: look %+v", names, l)
		}
		for k, n := range names {
			if l.Textures[k].Name != n {
				t.Errorf("%v: texture %d named %q", names, k, l.Textures[k].Name)
			}
		}
	}
	// baseTexture, oflowmap and uvDistortionMap: oflowmap is only flow's (which lacks
	// uvDistortionMap), uvDistortionMap only mesh's (which lacks oflowmap) — a set no single
	// program's textures are a superset of, so not laid out.
	tag, declared := synthParticleSubset(0x12345678, []string{"baseTexture", "oflowmap", "uvDistortionMap"})
	if _, err := ReadParticleLook(3, tag, declared); !errors.Is(err, ErrShaderNotLaidOut) {
		t.Errorf("base + oflowmap + uvDistortionMap: %v", err)
	}
}

// TestReadParticleLookExposureOverride: a shader derived from the mesh program (e2ec040c's shape:
// baseTexture, uvDistortionMap, alphaMap) exports the exposure override at the bytes it declares,
// as prt3 b7ebbb87 sets it (register 1: 0, 0, int 1, 0.0); the three base layouts list it at 24, 28.
// LOCAL-CHANGE (onyx fix/shield-arcs).
func TestReadParticleLookExposureOverride(t *testing.T) {
	names := []string{"baseTexture", "uvDistortionMap", "alphaMap"}
	slots := []int{92, 132, 196}
	declared := map[uint32]int{
		ShaderConstantHash("useExposureOverride"): 24,
		ShaderConstantHash("exposureAmount"):      28,
	}
	for k, n := range names {
		declared[ShaderConstantHash(n+"_texture_textureIndex")] = slots[k]
	}
	tag := synthParticleN(0x12345678, slots, 16, func(b []byte) {
		binary.LittleEndian.PutUint32(b[24:], 1)
		putF32(b, 28, 0)
	})
	l, err := ReadParticleLook(3, tag, declared)
	if err != nil {
		t.Fatal(err)
	}
	if !l.Derived || l.Program != ProgramMesh {
		t.Fatalf("look %+v", l)
	}
	if v := l.Constants["useExposureOverride"]; len(v) != 1 || v[0] != 1 {
		t.Errorf("useExposureOverride = %v, want [1]", v)
	}
	if v := l.Constants["exposureAmount"]; len(v) != 1 || v[0] != 0 {
		t.Errorf("exposureAmount = %v, want [0]", v)
	}
	// LOCAL-CHANGE (fix/br75-heat-flash): the heat programs 881b405d, d6b89d52, 16d89a79 too.
	for _, shader := range []uint32{0x9b1c511e, 0x0461c4a7, 0x96db07b6, 0x881b405d, 0xd6b89d52, 0x16d89a79} {
		c, _ := ParticleShaderConstants(shader)
		if c["useExposureOverride"] != 24 || c["exposureAmount"] != 28 {
			t.Errorf("%08x: override at %d, amount at %d, want 24, 28", shader, c["useExposureOverride"], c["exposureAmount"])
		}
	}
	// LOCAL-CHANGE (fix/shield-depleted-arcs): the plasma program's two flags.
	if c, _ := ParticleShaderConstants(0x7094f70e); c["plasmaDepthFadeAsPaletteV"] != 196 || c["plasmaDistortRandomOffset"] != 200 {
		t.Errorf("7094f70e: palette V flag at %d, random offset at %d, want 196, 200", c["plasmaDepthFadeAsPaletteV"], c["plasmaDistortRandomOffset"])
	}
	// The heat black/white point, each at its shader's own $Globals offset (libtool shader -head).
	for shader, at := range map[uint32]int{0x881b405d: 232, 0xd6b89d52: 296, 0x16d89a79: 168} {
		c, _ := ParticleShaderConstants(shader)
		if c["HEAT_BLACK_WHITE_POINT"] != at || c["heatTextureBlackPoint"] != at+4 ||
			c["heatTextureWhitePoint"] != at+8 || c["heatTextureMidPoint"] != at+12 {
			t.Errorf("%08x: heat black/white point at %d %d %d %d, want from %d", shader, c["HEAT_BLACK_WHITE_POINT"],
				c["heatTextureBlackPoint"], c["heatTextureWhitePoint"], c["heatTextureMidPoint"], at)
		}
	}
}

// synthParticleN: a particle on `shader` with textures at `slots` (in order) and `n` 16-byte
// constant records, filled by `fill` (nil: zeroed); the general form of synthParticle/
// synthParticleCenterOffset above, needed here for 84b96a4d's four textures (ported pattern from
// infinite-library particle_effects_test.go's synthParticleConsts, commit 76b778d).
func synthParticleN(shader uint32, slots []int, n int, fill func([]byte)) []byte {
	root := make([]byte, prt3RootSize)
	putTagRef(root, prt3OffShader, shader, groupShader)
	root[prt3OffBlend] = 9
	putBlockCount(root, prt3OffPostprocess, 1)
	post := make([]byte, prt3PostSize)
	post[prt3PostOffBlend] = 9
	putBlockCount(post, prt3PostOffTextures, len(slots))
	putBlockCount(post, prt3PostOffConsts, n)
	tex := make([]byte, len(slots)*prt3TextureSize)
	for k, s := range slots {
		putTagRef(tex, k*prt3TextureSize, 0xb0000000+uint32(k), groupBitmap)
		binary.LittleEndian.PutUint16(tex[k*prt3TextureSize+prt3TextureOffSlot:], uint16(s))
	}
	consts := make([]byte, n*prt3ConstantSize)
	if fill != nil {
		fill(consts)
	}
	return synthTag([][]byte{root, post, tex, consts},
		synthStruct{typ: 1, target: 1, parent: 0, field: prt3OffPostprocess},
		synthStruct{typ: 1, target: 2, parent: 1, field: prt3PostOffTextures},
		synthStruct{typ: 1, target: 3, parent: 1, field: prt3PostOffConsts})
}

// TestReadParticleLookShroudShellShaders verifies the DXIL-traced layouts for shdv 84b96a4d
// (prt3 e66f1245, Shroud Screen deploy/despawn hex-panel dome shell, forward PS a8afaf4e) and shdv
// 83b64e1a (prt3 3bb22cca/2a6c0504, forward PS dc597371), ported from infinite-library
// particle_effects_test.go's TestReadParticleLookShroudShellShaders (commit 76b778d).
func TestReadParticleLookShroudShellShaders(t *testing.T) {
	tag84 := synthParticleN(0x84b96a4d, []int{36, 64, 96, 168}, 16, func(b []byte) {
		putF32(b, 48, 6)
		putF32(b, 52, 4)
		putF32(b, 80, 1)
		putF32(b, 84, 2)
		putF32(b, 152, 2)
		putF32(b, 156, 10)
		putF32(b, 160, 0.5)
		putF32(b, 164, 2)
		putF32(b, 208, 1.5)
		putF32(b, 212, 1)
	})
	l, err := ReadParticleLook(0xe66f1245, tag84, nil)
	if err != nil {
		t.Fatalf("84b96a4d: %v", err)
	}
	if l.Program != ProgramRadial || l.Derived {
		t.Fatalf("84b96a4d: program=%q derived=%v", l.Program, l.Derived)
	}
	wantTex84 := []string{"Tex_01", "Texture_02", "Tex_Alpha", "Tex_03"}
	if len(l.Textures) != len(wantTex84) {
		t.Fatalf("84b96a4d: %d textures, want %d", len(l.Textures), len(wantTex84))
	}
	for i, nm := range wantTex84 {
		if l.Textures[i].Name != nm {
			t.Errorf("84b96a4d: tex[%d]=%q, want %q", i, l.Textures[i].Name, nm)
		}
	}
	if len(l.Constants["Tex_01_texture_transform"]) != 4 || l.Constants["Tex_01_texture_transform"][0] != 6 ||
		l.Constants["Tex_01_texture_transform"][1] != 4 || l.Constants["Tex_03_Pow"][0] != 1.5 ||
		l.Constants["CamDist_Min"][0] != 2 || l.Constants["CamDist_Max"][0] != 10 ||
		l.Constants["V_mult_01"][0] != 0.5 || l.Constants["V_mult_02"][0] != 2 {
		t.Errorf("84b96a4d constants unexpected: %v", l.Constants)
	}
	// Wrong slot for Tex_03 must fail.
	if _, err := ReadParticleLook(0xe66f1245, synthParticleN(0x84b96a4d, []int{36, 64, 96, 172}, 16, nil), nil); err == nil {
		t.Error("84b96a4d with wrong Tex_03 slot must fail")
	}

	tag83 := synthParticleN(0x83b64e1a, []int{40, 112, 192}, 16, func(b []byte) {
		putF32(b, 176, 8)
		putF32(b, 180, 4)
		putF32(b, 184, 0.01)
	})
	l83, err := ReadParticleLook(0x3bb22cca, tag83, nil)
	if err != nil {
		t.Fatalf("83b64e1a: %v", err)
	}
	if l83.Program != ProgramSprite || l83.Derived {
		t.Fatalf("83b64e1a: program=%q derived=%v", l83.Program, l83.Derived)
	}
	wantTex83 := []string{"baseTexture", "alphaMap", "fresnelGradientTexture"}
	if len(l83.Textures) != len(wantTex83) {
		t.Fatalf("83b64e1a: %d textures, want %d", len(l83.Textures), len(wantTex83))
	}
	for i, nm := range wantTex83 {
		if l83.Textures[i].Name != nm {
			t.Errorf("83b64e1a: tex[%d]=%q, want %q", i, l83.Textures[i].Name, nm)
		}
	}
	if l83.Constants["fresnelIntensity"][0] != 8 || l83.Constants["fresnelPower"][0] != 4 {
		t.Errorf("83b64e1a constants unexpected: %v", l83.Constants)
	}
}

// TestReadParticleLookRechargeLitFamily (LOCAL-CHANGE, ported from infinite-library
// particle_effects_test.go's test of the same name): the six lit shaders on Recharge's own
// effects that failed with ErrShaderNotLaidOut. All six read on ProgramLit with their textures in
// order; 9d637765 (41fb083d's rain system 6a89ea98) also reads its slide, distortion strength,
// alpha midpoint and depth fade at the Library's bytes.
func TestReadParticleLookRechargeLitFamily(t *testing.T) {
	for _, c := range []struct {
		shader  uint32
		slots   []int
		records int
		want    []string
	}{
		{0x552a3653, []int{40, 112, 176, 208}, 18, []string{"baseTexture", "alphaMap", "heatMap", "heatPaletteTexture"}},
		{0x32b3bcfd, []int{40, 112, 192, 256, 288}, 23, []string{"baseTexture", "alphaMap", "flowMap", "heatMap", "heatPaletteTexture"}},
		{0x1d7dea76, []int{92, 132, 196, 312}, 22, []string{"baseTexture", "uvDistortionMap", "alphaMap", "reflection_map"}},
		{0x9d637765, []int{92, 132, 196, 264, 340}, 24, []string{"baseTexture", "uvDistortionMap", "alphaMap", "normalMap", "reflection_map"}},
		{0x473c296e, []int{88, 132, 196, 260, 304}, 22, []string{"baseTexture", "uvDistortionMap", "alphaMap", "paletteTexture", "reflection_map"}},
		{0x2e926792, []int{92, 132, 196, 296}, 21, []string{"baseTexture", "uvDistortionMap", "normalMap", "reflection_map"}},
	} {
		l, err := ReadParticleLook(3, synthParticleN(c.shader, c.slots, c.records, nil), nil)
		if err != nil {
			t.Fatalf("%08x: %v", c.shader, err)
		}
		if l.Program != ProgramLit || l.Derived || len(l.Textures) != len(c.want) {
			t.Fatalf("%08x: program %q derived %v textures %+v", c.shader, l.Program, l.Derived, l.Textures)
		}
		for i, name := range c.want {
			if l.Textures[i].Name != name {
				t.Errorf("%08x: texture %d is %q, want %q", c.shader, i, l.Textures[i].Name, name)
			}
		}
	}
	l, err := ReadParticleLook(3, synthParticleN(0x9d637765, []int{92, 132, 196, 264, 340}, 24, func(b []byte) {
		putF32(b, 40, -1.5)                      // basemapSlideV
		putF32(b, 72, 0.25)                      // uvDistortionMapSlideV
		binary.LittleEndian.PutUint32(b[80:], 1) // baseMapUseScrollingUV
		putF32(b, 128, 0.6)                      // baseMapUVDistortionStrength
		putF32(b, 256, 0.6)                      // alphaTextureMidPoint
		putF32(b, 368, 3)                        // DepthFadeRange
	}), nil)
	if err != nil {
		t.Fatal(err)
	}
	k := l.Constants
	for name, want := range map[string]float64{"basemapSlideV": -1.5, "uvDistortionMapSlideV": 0.25, "baseMapUseScrollingUV": 1,
		"baseMapUVDistortionStrength": 0.6, "alphaTextureMidPoint": 0.6, "DepthFadeRange": 3} {
		if len(k[name]) == 0 || math.Abs(k[name][0]-want) > 1e-6 {
			t.Errorf("9d637765 %s = %v, want %v", name, k[name], want)
		}
	}
}

// LOCAL-CHANGE: nested variant names are attachment-specific.
func TestReadWeaponEffectVariants(t *testing.T) {
	root := make([]byte, weapRootSize)
	att := make([]byte, 2*weapAttachmentSize)
	putBlockCount(root, weapOffAttachments, 2)
	putTagRef(att, weapAttachOffType, 1, groupEffect)
	putTagRef(att, weapAttachmentSize+weapAttachOffType, 2, groupEffect)
	putBlockCount(att, weapAttachOffVariants, 2)
	variants := make([]byte, 8)
	binary.LittleEndian.PutUint32(variants, 0x12345678)
	binary.LittleEndian.PutUint32(variants[4:], 0x1ec48c7a)
	tag := synthTag([][]byte{root, att, variants}, synthStruct{typ: 1, target: 1, parent: 0, field: weapOffAttachments}, synthStruct{typ: 1, target: 2, parent: 1, field: weapAttachOffVariants})
	w, err := ReadWeaponEffects(1, tag)
	if err != nil {
		t.Fatal(err)
	}
	if len(w.Attachments) != 2 || !reflect.DeepEqual(w.Attachments[0].Variants, []uint32{0x12345678, 0x1ec48c7a}) || len(w.Attachments[1].Variants) != 0 {
		t.Fatalf("variants: %+v", w.Attachments)
	}
}
