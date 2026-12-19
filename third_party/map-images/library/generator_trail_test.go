// LOCAL-CHANGE: Ported from infinite-library deffff1.
package library

import (
	"math"
	"testing"
)

// TestReadTrailMaterial decodes a synthetic trail generator at the trail shaders' $Globals bytes
// (the reflection of 800a0cef's update program ada7a716): integers, floats, a float3, the alpha
// map's transform found after its frame count, a constant GPU property, the color property, the two
// textures by register, the U its traced forward program passes, a field the shader does not
// declare, and a trail shader without a traced forward program.
func TestReadTrailMaterial(t *testing.T) {
	at := map[string]int{
		"baseMap_texture_textureIndex": 48, "alphaMap_texture_textureIndex": 116, "alphaMap_texture_frameCount": 124, // transform at 128
		"max_count": 228, "trailPrimitiveShape": 236, "initialSegmentWidth": 244, "velocityZ": 288,
		"lifetime": 316, "maxSegmentLength": 320, "segmentBaseColor": 416, "segmentColorProperty": 448,
	}
	declared := map[uint32]int{}
	for name, off := range at {
		declared[ShaderConstantHash(name)] = off
	}
	regs := make([]BeamConstantRegister, 44)
	set := func(off int, v float32) { regs[off/16][off%16/4] = v }
	setInt := func(off int, v int32) { set(off, math.Float32frombits(uint32(v))) }
	setInt(124, 1)
	for k, v := range []float32{2, 1, 0.5, 0} {
		set(128+4*k, v)
	}
	setInt(228, 100)
	setInt(236, 0)
	set(244, 0.05)
	set(288, 0.5) // velocityZ: the constant 0.5
	set(292, float32(1<<21))
	set(316, 0.25)
	set(320, 0.05)
	for k, v := range []float32{1, 0.5, 0.25} {
		set(416+4*k, v)
	}
	set(448, 0) // segmentColorProperty: entries 1 to 2 by input 4
	set(460, float32(4<<17|2<<3|1))
	alt := []BeamConstantRegister{{math.Float32frombits(0)}, {1, 1, 1}, {0.5, 0.5, 0.5}, {0, 0, 0}}
	g := BeamGenerator{Name: 0x11, Shader: 0x800a0cef, Constants: regs, AlternateConsts: alt,
		Textures: []uint32{0xa, 0xb}, TextureRegisters: []int{116, 48}}
	m, err := ReadTrailMaterial(g, declared)
	if err != nil {
		t.Fatal(err)
	}
	if m.Ints["max_count"] != 100 || m.Ints["trailPrimitiveShape"] != 0 {
		t.Errorf("ints %v", m.Ints)
	}
	if f := m.Floats["maxSegmentLength"]; len(f) != 1 || f[0] != 0.05 {
		t.Errorf("maxSegmentLength %v", f)
	}
	if f := m.Floats["segmentBaseColor"]; len(f) != 3 || f[1] != 0.5 || f[2] != 0.25 {
		t.Errorf("segmentBaseColor %v", f)
	}
	if f := m.Floats["alphaMap_texture_transform"]; len(f) != 4 || f[0] != 2 || f[2] != 0.5 {
		t.Errorf("alphaMap_texture_transform %v", f)
	}
	if v := m.Properties["velocityZ"]; v.Constant == nil || *v.Constant != 0.5 {
		t.Errorf("velocityZ %+v", v)
	}
	if c := m.ColorProps["segmentColorProperty"]; c == nil || c.Constant != nil || c.Input != 4 || c.From != 1 || c.To != 2 {
		t.Errorf("segmentColorProperty %+v", c)
	}
	if m.Textures["alphaMap"] != 0xa || m.Textures["baseMap"] != 0xb {
		t.Errorf("textures %v", m.Textures)
	}
	if m.UV != TrailUVDistance {
		t.Errorf("uv %q", m.UV)
	}
	missing := false
	for _, n := range m.Missing {
		missing = missing || n == "baseMapSlideRateU"
	}
	if !missing {
		t.Errorf("baseMapSlideRateU not listed as missing: %v", m.Missing)
	}
	// LOCAL-CHANGE: infinite-library 559c201d's palette trail case (the Dynamo's 3f3024a7).
	g.Shader = 0x3f3024a7
	at["paletteMap_texture_textureIndex"] = 84
	at["paletteMap_texture_frameCount"] = 92
	at["paletteMapFrameIndexProperty"] = 96
	at["paletteMapAnimRate"] = 100
	declared[ShaderConstantHash("paletteMap_texture_textureIndex")] = 84
	declared[ShaderConstantHash("paletteMap_texture_frameCount")] = 92
	declared[ShaderConstantHash("paletteMapFrameIndexProperty")] = 96
	declared[ShaderConstantHash("paletteMapAnimRate")] = 100
	setInt(92, 4)
	set(96, 0.25)
	set(100, 1.5)
	g.Textures = []uint32{0xa, 0xb, 0xc}
	g.TextureRegisters = []int{116, 48, 84}
	mp, err := ReadTrailMaterial(g, declared)
	if err != nil {
		t.Fatal(err)
	}
	if mp.UV != TrailUVLength || mp.Textures["paletteMap"] != 0xc || mp.Ints["paletteMap_texture_frameCount"] != 4 {
		t.Errorf("palette trail %+v", mp)
	}
	if f := mp.Floats["paletteMapFrameIndexProperty"]; len(f) != 1 || f[0] != 0.25 {
		t.Errorf("paletteMapFrameIndexProperty %v", f)
	}
	g.Shader = 0x12345678
	if _, err := ReadTrailMaterial(g, declared); err == nil {
		t.Error("a trail shader without a traced forward program read")
	}
}

// TestReadLitTrailMaterial (LOCAL-CHANGE, onyx): 544876ba, the Spike's lit trail, reads as a trail
// at distance U with its lit fields (aaf4de3c generator 1: inputRoughness 0.8, constantSunShadow 1);
// an unlit trail shader does not read them.
func TestReadLitTrailMaterial(t *testing.T) {
	at := map[string]int{"baseMap_texture_textureIndex": 48, "inputRoughness": 500, "constantSunShadow": 504, "inputMetallic": 508}
	declared := map[uint32]int{}
	for name, off := range at {
		declared[ShaderConstantHash(name)] = off
	}
	regs := make([]BeamConstantRegister, 40)
	regs[500/16][500%16/4] = 0.8
	regs[504/16][504%16/4] = 1
	g := BeamGenerator{Name: 0x22, Shader: 0x544876ba, Constants: regs, Textures: []uint32{0xb}, TextureRegisters: []int{48}}
	m, err := ReadTrailMaterial(g, declared)
	if err != nil {
		t.Fatal(err)
	}
	if !m.Lit || m.UV != TrailUVDistance || m.Floats["inputRoughness"][0] != 0.8 || m.Floats["constantSunShadow"][0] != 1 || m.Floats["inputMetallic"][0] != 0 {
		t.Errorf("lit trail %+v", m)
	}
	// LOCAL-CHANGE (fix/streak-trails): 8e501074, the blast carriers' lit trail, U along the length.
	g.Shader = 0x8e501074
	if m, err = ReadTrailMaterial(g, declared); err != nil || !m.Lit || m.UV != TrailUVLength || m.Floats["inputRoughness"][0] != 0.8 {
		t.Errorf("8e501074 trail %+v err %v", m, err)
	}
	g.Shader = 0xf021d4cb
	if m, err = ReadTrailMaterial(g, declared); err != nil || m.Lit || m.Floats["inputRoughness"] != nil {
		t.Errorf("unlit trail lit %v floats %v err %v", m.Lit, m.Floats, err)
	}
}
