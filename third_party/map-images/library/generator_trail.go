// LOCAL-CHANGE: Ported from infinite-library 559c201d (deffff1 first; 559c201d adds the five unlit trail shaders and paletteMap).
package library

// The trail generators' material (docs/SOLVED.md "Trail generators"): the effect generators
// (`efge`, beam.go) whose shader declares `trailPrimitiveShape` (GeneratorTrail). The engine runs a
// trail as compute programs over a segment buffer, as the beam (generator_beam.go): the initial
// state writes two segments at the emitter, the per-frame emission lays segments along the
// emitter's path a maxSegmentLength apart, the update ages and moves each segment, and the forward
// vertex program draws the segments as one camera-facing triangle strip. The programs (DXC
// listings, research only, under %TEMP%\infinite-library-dxc\trails\, of shdv 800a0cef): c372b5bf
// the initial state, e416050a the per-frame emission (5d305e43 the same recipe for the event's
// end), ada7a716 the segment update, vertex 34aed96f and pixel 94d00b27 the forward draw. The other
// trail shaders run the same compute recipes (field for field, bafe0235/0f35bd18/0638f410 and
// 22978561/135e7667/6220a428) with their own forward programs (TrailUV). effects.js (Trails) runs
// them; this reads what they read.
//
// LAYOUT — the generator's postprocess material constants are the shader's $Globals (696 bytes for
// 800a0cef, the reflection of ada7a716; the shaders without the scrolling base map declare ten
// fields fewer), read by the names the shader declares, as the beam's: integers and booleans
// stored as integers, reals as floats, the GPU properties (the float4 fields the compute programs
// evaluate) as the shield's descriptors, segmentColorProperty as a color property (ada7a716
// L12143: segmentBaseColor x the table color). The texture transforms are the float4 after their
// frame count (baseMap 56 -> 64, alphaMap 124 -> 128 on 800a0cef), as the template's.

import "fmt"

// trailFields are the trail shaders' $Globals fields the page reads, by DXIL reflection name.
var trailFields = map[string]genField{
	"useExposureOverride": genInt, "exposureAmount": genFloat1,
	"fixedRandomSeed": genInt, "allowStationaryEmission": genInt, "max_count": genInt, "maxTrailLength": genFloat1,
	"trailPrimitiveShape": genInt, "numNgonSides": genInt, "initialSegmentWidth": genFloat1,
	"velocityX": genProperty, "velocityY": genProperty, "velocityZ": genProperty,
	"inheritEmitterUp": genInt, "dontCreateEndingSegment": genInt, "releaseRootSegment": genInt,
	"lifetime": genFloat1, "maxSegmentLength": genFloat1,
	"segmentWidthProperty": genProperty, "segmentInitialRotation": genProperty, "segmentRotationRate": genProperty,
	"clampScreenWidth": genInt, "minScreenWidth": genFloat1, "maxScreenWidth": genFloat1,
	"segmentIntensityProperty": genProperty, "segmentBaseColor": genFloat3, "tintInsteadOfReplace": genInt,
	"colorOverrideMode": genInt, "segmentColorProperty": genColor,
	"segmentAlphaProperty": genProperty, "segmentAlphaProperty2": genProperty,
	"simulateGravity": genInt, "gravityStrength": genProperty,
	"simulateAirResistance": genInt, "airResistanceStrength": genProperty,
	"simulateGlobalWind": genInt, "globalWindStrength": genProperty, "globalWindFriction": genFloat1,
	"simulateDynamicWind":                     genInt,
	"multiplyDistanceFadeByParentEffectScale": genInt,
	"nearFadeFalloffRange":                    genFloat2, "nearFadeFalloffReduction": genFloat1,
	"farFadeFalloffRange": genFloat2, "farFadeFalloffReduction": genFloat1,
	"doEdgeFade": genInt, "edgeFadeRangeInv": genFloat1, "edgeFadeCutoff": genFloat1,
	"baseMapRandomOffset": genInt, "randomPerSegmentForBasemapRandomOffset": genInt,
	"baseMapSlideRateU": genFloat1, "baseMapSlideRateV": genFloat1, "baseMapScaleU": genFloat1, "baseMapScaleV": genFloat1,
	"baseMapScaleRateU": genFloat1, "baseMapScaleRateV": genFloat1, "baseMapRotationRate": genFloat1,
	"baseMap_texture_textureIndex": genInt, "baseMap_texture_frameCount": genInt, "baseMap_texture_transform": genFloat4,
	"baseMapRotation": genInt, "baseMapSingleChannelColor": genInt, "baseMapFrameIndexProperty": genProperty,
	"baseMapAnimRate":   genFloat1,
	"baseMapBlackPoint": genFloat1, "baseMapWhitePoint": genFloat1, "baseMapMidPoint": genFloat1,
	"paletteMap_texture_textureIndex": genInt, "paletteMap_texture_frameCount": genInt,
	"paletteMapFrameIndexProperty": genFloat1, "paletteMapAnimRate": genFloat1,
	"alphaMap_texture_textureIndex": genInt, "alphaMap_texture_frameCount": genInt, "alphaMap_texture_transform": genFloat4,
	"applyScrollingToAlphaMap": genInt, "alphaMapRotation": genInt, "alphaMapFrameIndexProperty": genFloat1,
	"alphaMapAnimRate": genFloat1, "alphaMapUseRedChannel": genInt,
	"useAlphaBlackWhitePoint": genInt, "alphaBlackPoint": genProperty, "alphaWhitePoint": genProperty,
}

// trailTextures are the trail shaders' textures, by the field holding its index (the pixel
// programs sample baseMap, optional paletteMap indexed by baseMap.r, and optional alphaMap).
var trailTextures = map[string]string{
	"baseMap_texture_textureIndex":    "baseMap",
	"paletteMap_texture_textureIndex": "paletteMap",
	"alphaMap_texture_textureIndex":   "alphaMap",
}

// The U coordinate a trail's forward vertex program passes along the strip (TrailMaterial.UV): the
// segment's laid distance (+64, the emitter's travel summed as the emission lays it) or its
// distance along the trail over the trail's length (+60 high / shared +8).
const (
	TrailUVDistance = "distance"
	TrailUVLength   = "length"
)

// trailUV is, per traced trail shader, the U its forward vertex program (group 7, entry 7) passes:
// a compiled option of the program, not a field of its $Globals (800a0cef and b3376324 declare the
// same 84 fields). The listings: 34aed96f (800a0cef, TEXCOORD4 from +64), 7e0e0cd3 (b3376324,
// TEXCOORD4 from +60 / total), a8f23303 (5da790ad, TANGENT0.x = +60 / total), 01a2ef29 (d2849c4b,
// TANGENT0.x = +64), ffdbb9e1 (d7e45969, TANGENT0.x = +64); and the five unlit variants traced in
// docs/research/effects-gaps.md: 6b407424 (3f3024a7, +60 / total, PS 20c37dbf palette+alpha),
// 6cff38e3 (f021d4cb, +64, PS 20c37dbf palette+alpha), 2ec3c92a (b206f44e, +60 / total, PS
// 279db7f5 base-only), 4545a05e (138a1402, +64, PS 279db7f5 base-only), 09b60ea1 (a95885de,
// +60 / total, PS 7b8f62af palette, no alphaMap). A trail shader not listed has no traced forward
// program and is not drawn.
var trailUV = map[uint32]string{
	0x800a0cef: TrailUVDistance,
	0xb3376324: TrailUVLength,
	0x5da790ad: TrailUVLength,
	0xd2849c4b: TrailUVDistance,
	0xd7e45969: TrailUVDistance,
	0x3f3024a7: TrailUVLength,
	0xf021d4cb: TrailUVDistance,
	0xb206f44e: TrailUVLength,
	0x138a1402: TrailUVDistance,
	0xa95885de: TrailUVLength,
	// LOCAL-CHANGE (onyx, infinite-library docs/research/lit-generators.md section 2): 544876ba, the
	// Spike's lit trail: vertex e9c42001 is 6cff38e3 with its registers 48 bytes lower, U +64.
	0x544876ba: TrailUVDistance,
	// LOCAL-CHANGE (fix/streak-trails): 8e501074, the lit trail of the Frag and Spike blast carriers'
	// child effe 187ef3ed (efge d0470cae): vertex 040ae66e has no +64 load and its TEXCOORD3.x is
	// `%502 = fdiv %141, %169`, the +60 high half over the shared +8 total, the same instruction as
	// 3f3024a7's 6b407424 (U +60 / total).
	0x8e501074: TrailUVLength,
}

// trailLit are the traced trail shaders whose forward pixel program lights the strip (LOCAL-CHANGE,
// onyx): 544876ba's ca01c245, no specular, the sun times constantSunShadow, the irradiance at N.
// 8e501074 binds the same pixel programs (ca01c245, 22b5cdbf, 1ad855e2, 48a3d1c5; fix/streak-trails).
var trailLit = map[uint32]bool{0x544876ba: true, 0x8e501074: true}

// trailLitFields are the lit trails' own fields (TrailMaterial.Lit), read with trailFields.
var trailLitFields = map[string]genField{
	"inputMetallic": genFloat1, "inputRoughness": genFloat1, "inputNonMetalIor": genFloat1, "constantSunShadow": genFloat1,
}

// TrailMaterial is a trail generator's material: the $Globals fields its shader declares, by name,
// its GPU properties and color property, its function records and color table, its textures by
// role, and the U its forward program passes (TrailUVDistance, TrailUVLength).
type TrailMaterial struct {
	Ints       map[string]int32                   `json:"ints"`
	Floats     map[string][]float32               `json:"floats"`
	Properties map[string]GeneratorProperty       `json:"properties"`
	ColorProps map[string]*GeneratorColorProperty `json:"colorProperties"`
	Functions  []ShieldFunction                   `json:"functions"`
	Colors     [][3]float32                       `json:"colors"`
	UV         string                             `json:"uv"`
	// Lit: the forward pixel program lights the strip (trailLit; LOCAL-CHANGE, onyx).
	Lit bool `json:"lit,omitempty"`
	// Textures are the `bitm` GlobalIDs by role (baseMap, alphaMap).
	Textures map[string]uint32 `json:"-"`
	// Missing are the fields the shader does not declare, sorted.
	Missing []string `json:"missing,omitempty"`
}

// ReadTrailMaterial decodes generator g's material as a trail's, its fields found at the bytes its
// shader declares (declared, Game.ShaderParameters). A shader whose forward program is not traced
// (trailUV) is an error.
func ReadTrailMaterial(g BeamGenerator, declared map[uint32]int) (*TrailMaterial, error) {
	uv, ok := trailUV[g.Shader]
	if !ok {
		return nil, fmt.Errorf("library: trail generator %08x: shader %08x's forward program is not traced", g.Name, g.Shader)
	}
	fields := trailFields
	if trailLit[g.Shader] {
		fields = map[string]genField{}
		for k, v := range trailFields {
			fields[k] = v
		}
		for k, v := range trailLitFields {
			fields[k] = v
		}
	}
	f, err := readGeneratorFields(g, declared, fields, trailTextures)
	if err != nil {
		return nil, err
	}
	return &TrailMaterial{Ints: f.ints, Floats: f.floats, Properties: f.props, ColorProps: f.colors,
		Functions: f.functions, Colors: f.table, UV: uv, Lit: trailLit[g.Shader], Textures: f.textures, Missing: f.missing}, nil
}

// TrailMaterialOf reads generator g's material as a trail's from its shader's declared parameters.
func (gm *Game) TrailMaterialOf(g BeamGenerator) (*TrailMaterial, error) {
	declared, err := gm.ShaderParameters(g.Shader)
	if err != nil {
		return nil, err
	}
	return ReadTrailMaterial(g, declared)
}
