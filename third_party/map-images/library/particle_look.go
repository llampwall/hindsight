// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from The Library's particle_look.go
// (infinite-library 984a617, 2026-11-22; first port 85a64c2). CenterOffset (prt3OffCenterOffset,
// below) is a further port of infinite-library's own particle_look.go "CENTER OFFSET" (+0x18)
// decode, landed there in commit 1080d16 and wired for rendering in cf0712d (effects.js
// Pools.write), both after 85a64c2/984a617.
package library

// What a particle (`prt3`) draws: its shader, the textures bound to it by name, its blend mode,
// the shader constants the object view's particle programs read, and its mesh (a `pmdf`, for a
// mesh particle).
//
// LAYOUT (this build; mapextractor/internal/himap/prt3.go measures the root on all 3964 particles):
//
//	root (0xe0)        +0x10 appearance flags u32 (bit 0 double-sided, bit 1 no depth test, bit 4
//	                   mesh particle), +0x20 material shader (`shdv` reference), +0x50 postprocess
//	                   block (0xa0 a record, one per particle), +0x74 alpha blend mode u8, +0xa4
//	                   Model (`pmdf` reference)
//	postprocess (0xa0) +0x00 textures block (56 bytes: bitmap reference +0, slot u16 +0x2a, the byte
//	                   of the texture's index constant), +0x54 alpha blend mode u8, +0x58 constants
//	                   block (16 bytes a record, the shader's `$Globals` laid end to end)
//
// The blend mode is in the postprocess record (Installation 08's reader) and in the root's material
// struct (himap's census). On the Shock Rifle's arcs (c2c1d7da), an additive glow, the root's reads 0
// (opaque) and the postprocess record's 9 (add_src_times_srcalpha): the postprocess record's is used,
// the root's kept as RootBlend.
//
// SHADER LAYOUTS (particleShaders). A constant's byte in `$Globals` is the shader's own: Installation
// 08 read them from the DXIL reflection of each shader's pixel bytecode (`shbc`, Microsoft's dxc
// -dumpbin), himap/effet_arme.go, see NOTICE.md, and checked them against the parameters the
// shader tag declares (the StringID of the lowercased name at the same byte). Three shaders are
// laid out: the billboard sprite 9b1c511e, the flow-mapped billboard 0461c4a7 and the mesh particle
// 96db07b6. A texture record's slot is checked against its name's index constant, so a texture is
// never bound under the wrong name.
//
// ANOTHER SHADER is read from the parameters it declares (ReadParticleLook's `declared`): each
// texture record is named by the texture whose index constant the shader declares at the record's
// slot, and the shader is drawn by the program whose textures are a SUBSET of one laid out (the
// mesh particle's four textures on 1b9b5020, for one; a sprite missing its alpha map or palette, for
// another: docs/SOLVED.md "Particle effects" part 4, 2026-11-21, e478aa64 base only, 4391da18 base
// and palette, e2ec040c base and alpha). Its constants are read at the bytes the shader declares for
// their names (a constant tied to an absent texture is simply never declared, so it drops out on its
// own). Inferred, not read: that a shader with a subset of a laid-out program's textures and
// parameter names computes its pixels the same way, with the absent texture's effect skipped
// (effects.js materialOf: no alpha map leaves alpha at the base texture's own alpha channel, no
// palette leaves color at the base texture's own RGB instead of indexing through it; both named
// approximations, no DXIL pixel bytecode read to confirm them). A shader whose textures resolve to
// a set no laid-out program's is a superset of, or to a name none of the programs uses (881b405d's
// two unnamed textures, for one), is not drawn (ErrShaderNotLaidOut), and the census counts them by
// shader, unless the pixel program tracer read its program and found the sprite program's material
// core in it (tracedCores): then the textures that core does not read are bound but left out of the
// subset test.

import (
	"errors"
	"fmt"
	"strings"
)

// Groups read.
const (
	groupShader        = "shdv"
	groupBitmap        = "bitm"
	GroupParticleModel = "pmdf"
)

// Layout of a particle (see the header).
const (
	prt3RootSize      = 0xe0
	prt3OffAppearance = 0x10
	// prt3OffCenterOffset (LOCAL-CHANGE, infinite-theater-3d onyx, ported from infinite-library
	// particle_look.go "CENTER OFFSET" +0x18): the root's two-f32 (x, y) offset of the drawn
	// quad/mesh's own center from the particle's position, in the particle's own local billboard
	// plane; {0, 0} on 86.8% of real tags (infinite-library docs/research/coverage-prt3.md).
	prt3OffCenterOffset = 0x18
	prt3OffShader       = 0x20
	prt3OffPostprocess  = 0x50
	prt3OffBlend        = 0x74
	prt3OffModel        = 0xa4
	// prt3OffSprites / prt3SpriteSize (LOCAL-CHANGE, infinite-theater-3d onyx): the root's "runtime
	// m_gpu_data" struct's "runtime m_sprite" block (Z-15 prt3.xml; infinite-library
	// mapextractor/internal/himap/prt3.go), one 0x10 record per sprite holding the 4-real
	// "runtime gpu_sprite_array": the quad's corner rect, offset (x, y) and scale (z, w), which the
	// particle vertex program reads as cbParticleCachedConstants.spriteOffsetAndScale.
	prt3OffSprites      = 0xc0
	prt3SpriteSize      = 0x10
	prt3PostSize        = 0xa0
	prt3PostOffTextures = 0x00
	prt3PostOffBlend    = 0x54
	prt3PostOffConsts   = 0x58
	prt3TextureSize     = 56
	prt3TextureOffSlot  = 0x2a
	// prt3TextureOffTransform (LOCAL-CHANGE, infinite-theater-3d onyx): the texture record's
	// "transform register index" (Z-15 prt3.xml, u16 at +0x28, 0xffff for none): the material
	// constant register (16 bytes each) holding the texture's UV transform, scale (x, y) and offset
	// (z, w). A derived shader need not declare <name>_texture_transform as a parameter (bf9d915f
	// declares baseTexture's index at 84 and nothing at 96), yet its $Globals listing puts the
	// float4 there, and the record names it: register 6 (byte 96) for baseTexture and 10 (byte 160)
	// for alphaMap on Live Fire's Grad Board particles 10d0d486 and 25d63567 (`libtool tag`,
	// `libtool shader bf9d915f -head`).
	prt3TextureOffTransform = 0x28
	prt3ConstantSize        = 16
)

// ErrShaderNotLaidOut reports a particle shader whose constant layout the reader does not hold.
var ErrShaderNotLaidOut = errors.New("library: particle shader not laid out")

// Kinds of a shader constant.
const (
	constFloat   = iota // float
	constInt            // bool, int, uint (32 bits)
	constVector         // float4
	constVector3        // float3 (packed at any 4-byte boundary)
)

type shaderConstant struct {
	name string
	at   int
	kind int
}

// ParticleProgram names the object view's particle program a shader draws with.
type ParticleProgram string

// Particle programs (effects.js).
const (
	ProgramSprite     ParticleProgram = "sprite"
	ProgramFlow       ParticleProgram = "flow"
	ProgramMesh       ParticleProgram = "mesh"
	ProgramHeat       ParticleProgram = "heat"
	ProgramReflect    ParticleProgram = "reflect"
	ProgramDistortion ParticleProgram = "distortion"
	// ProgramLit: the lit particle shaders (cd761c37, 3bdf674a), drawn with the object view's own
	// sun and ambient standing in for the engine's lighting (docs/SOLVED.md "Pixel program tracer").
	ProgramLit      ParticleProgram = "lit"
	ProgramMask     ParticleProgram = "mask"
	ProgramGradient ParticleProgram = "gradient"
	// ProgramSelfPalette: eba5df59 (below), whose palette is indexed by its own base sample's red
	// channel on both axes, not the usual (index, buf[+112].z).
	ProgramSelfPalette ParticleProgram = "selfpalette"
	// ProgramTint: 2aed88e9 (below), one texture tinted per particle (docs/SOLVED.md "Pixel program
	// tracer").
	ProgramTint ParticleProgram = "tint"
	// ProgramRadial: the radial/ripple shaders (0a653423 and the rest, below): polar textures read
	// at the base UV, a ripple-noise modulate of the alpha, optional mask textures. No lighting.
	// 53c6b84a and 7cb69411 (below) are left out, not drawn.
	ProgramRadial ParticleProgram = "radial"
)

type shaderLayout struct {
	program   ParticleProgram
	textures  []string
	constants []shaderConstant
}

// has reports whether the layout already carries constant `name` (LOCAL-CHANGE, fix/oddball-fp-flame-fade).
func (s shaderLayout) has(name string) bool {
	for _, c := range s.constants {
		if c.name == name {
			return true
		}
	}
	return false
}

// Constant lists of the three particle shaders (see the header).
//
// LOCAL-CHANGE (onyx fix/shield-arcs): the three carry the exposure override, useExposureOverride
// at byte 24 and exposureAmount at 28 (each shader's own $Globals reflection: 9b1c511e shbc
// d1b154e1, 0461c4a7 shbc 2ecd5ea5, 96db07b6 shbc 8393c3e9, and the derived e2ec040c shbc f3b6d27e).
// Their forward pixel programs end with m = c x pvExposure (cbPerView reg 37.x) and, when the
// override is set, out = c + exposureAmount x (m - c) (e2ec040c f3b6d27e, %439-%468): amount 0
// draws the raw, unexposed color. Derived layouts take them from the base list as declared.
var (
	spriteConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 36, constInt}, {"baseTexture_texture_frameCount", 44, constInt},
		{"baseTexture_texture_transform", 48, constVector}, {"baseTextureInvert", 64, constInt},
		{"baseTextureDesaturation", 68, constFloat}, {"ALBEDO_BLACK_WHITE_POINT", 72, constInt},
		{"baseTextureBlackPoint", 76, constFloat}, {"baseTextureWhitePoint", 80, constFloat},
		{"baseTextureMidPoint", 84, constFloat}, {"applyBWPToBaseAlpha", 88, constInt},
		{"SYNC_TEXTURE_ANIM", 92, constInt}, {"alphaMap_texture_textureIndex", 96, constInt},
		{"alphaMap_texture_frameCount", 104, constInt}, {"alphaMap_texture_transform", 112, constVector},
		{"alphaMapFrameIndex", 128, constFloat}, {"alphaMapAnimationRate", 132, constFloat},
		{"useAlphaMapRed", 136, constInt}, {"alphaTextureInvert", 140, constInt},
		{"ALPHA_BLACK_WHITE_POINT", 144, constInt}, {"alphaTextureBlackPoint", 148, constFloat},
		{"alphaTextureWhitePoint", 152, constFloat}, {"alphaTextureMidPoint", 156, constFloat},
		{"paletteTexture_texture_textureIndex", 160, constInt}, {"paletteTexture_texture_frameCount", 168, constInt},
		{"DepthFadeRange", 192, constFloat}, {"DepthFadeInvert", 196, constInt}, {"DepthFadeExponent", 200, constFloat},
	}
	flowConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 36, constInt}, {"baseTexture_texture_frameCount", 44, constInt},
		{"baseTexture_texture_transform", 48, constVector}, {"baseTextureInvert", 64, constInt},
		{"baseTextureDesaturation", 68, constFloat}, {"ALBEDO_BLACK_WHITE_POINT", 72, constInt},
		{"baseTextureBlackPoint", 76, constFloat}, {"baseTextureWhitePoint", 80, constFloat},
		{"baseTextureMidPoint", 84, constFloat}, {"applyBWPToBaseAlpha", 88, constInt},
		{"SYNC_TEXTURE_ANIM", 92, constInt}, {"paletteTexture_texture_textureIndex", 96, constInt},
		{"paletteTexture_texture_frameCount", 104, constInt}, {"oflowmap_texture_textureIndex", 108, constInt},
		{"oflowmap_texture_frameCount", 116, constInt}, {"oflowmap_texture_transform", 128, constVector},
		{"flowStrength", 164, constFloat},
		{"DepthFadeRange", 192, constFloat}, {"DepthFadeInvert", 196, constInt}, {"DepthFadeExponent", 200, constFloat},
	}
	meshConstants = []shaderConstant{
		{"SphereWarpStrength", 4, constFloat}, {"premultiplied_alpha_scale", 8, constFloat},
		{"do_unpremultiply_alpha", 12, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"basemapSlideU", 36, constFloat}, {"basemapSlideV", 40, constFloat},
		{"basemapScaleU", 44, constFloat}, {"basemapScaleV", 48, constFloat},
		{"basemapScaleRateU", 52, constFloat}, {"basemapScaleRateV", 56, constFloat},
		{"basemapRotationRate", 60, constFloat}, {"basemapRandomOffset", 64, constInt},
		{"uvDistortionMapSlideU", 68, constFloat}, {"uvDistortionMapSlideV", 72, constFloat},
		{"uvDistortionRandomOffset", 76, constInt}, {"baseMapUseScrollingUV", 80, constInt},
		{"distortionMapIsZeroCentered", 84, constInt}, {"baseTexture_texture_textureIndex", 88, constInt},
		{"baseTexture_texture_frameCount", 96, constInt}, {"baseTexture_texture_transform", 112, constVector},
		{"baseMapUVDistortionStrength", 128, constFloat}, {"uvDistortionMap_texture_textureIndex", 132, constInt},
		{"uvDistortionMap_texture_frameCount", 140, constInt}, {"uvDistortionMap_texture_transform", 144, constVector},
		{"baseTextureInvert", 160, constInt}, {"baseTextureDesaturation", 164, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 168, constInt}, {"baseTextureBlackPoint", 172, constFloat},
		{"baseTextureWhitePoint", 176, constFloat}, {"baseTextureMidPoint", 180, constFloat},
		{"applyBWPToBaseAlpha", 184, constInt}, {"SYNC_TEXTURE_ANIM", 188, constInt},
		{"alphaMapUseScrollingUV", 192, constInt}, {"alphaMap_texture_textureIndex", 196, constInt},
		{"alphaMap_texture_frameCount", 204, constInt}, {"alphaMap_texture_transform", 208, constVector},
		{"alphaMapUVDistortionStrength", 224, constFloat}, {"alphaMapFrameIndex", 228, constFloat},
		{"alphaMapAnimationRate", 232, constFloat}, {"useAlphaMapRed", 236, constInt},
		{"alphaTextureInvert", 240, constInt}, {"ALPHA_BLACK_WHITE_POINT", 244, constInt},
		{"alphaTextureBlackPoint", 248, constFloat}, {"alphaTextureWhitePoint", 252, constFloat},
		{"alphaTextureMidPoint", 256, constFloat}, {"paletteTexture_texture_textureIndex", 260, constInt},
		{"paletteTexture_texture_frameCount", 268, constInt}, {"fresnelIntensity", 272, constFloat},
		{"fresnelPower", 276, constFloat}, {"opacityMin", 280, constFloat}, {"fresnelInvert", 284, constInt},
		{"DepthFadeRange", 304, constFloat}, {"DepthFadeInvert", 308, constInt}, {"DepthFadeExponent", 312, constFloat},
	}
)

// Heat overlay (particleShaders below: 881b405d, d6b89d52, 16d89a79), traced from each shader's own
// DXIL pixel bytecode (`-dumpbin -Fc`, research harness dxc_dump_gamefiles_test.go, 2026-11-21): a
// second texture (heatMap) sampled and raised to heatFalloff (the IR's log/mul/exp is `pow`), the
// result indexing heatPaletteTexture at (heatPow, the base palette's own V) and scaled by heatPow
// again, added to the base/palette color scaled by heatIntensity (effects.js materialOf/FRAGMENT,
// HEAT_SHADER); when heatAffectsAlpha, heatIntensity times the heat color's luminance (BT.709
// weights, close to but not bit-for-bit the IR's own constants) is added to alpha before the
// particle's own vColor.a multiply. The heat map is read on the particle's own frame (the frame the
// base reads, frac(particle buffer +64 .z + .w)) scaled by the heat map's own frame count
// (heatMap_texture_frameCount, read by the pixel program tracer, docs/SOLVED.md "Pixel program
// tracer"; d6b89d52 with oflowAffectsHeat reads it on the flow map's frames instead, not drawn).
// LOCAL-CHANGE (fix/br75-heat-flash): the three lists carry the exposure override
// (useExposureOverride 24, exposureAmount 28) and the heat black/white point (HEAT_BLACK_WHITE_POINT,
// heatTextureBlackPoint/WhitePoint/MidPoint), each at its shader's own $Globals offset. Every heat
// pixel program reads both: 881b405d bf4bc711 lines 1061-1105 remap the heat color by its
// luminance's black/white/mid points (0.2125, 0.7154, 0.0721 weights) before the heatIntensity
// scale, and lines 1218-1234 apply out = c + exposureAmount x (c x pvExposure - c) when the
// override is set (the same $Globals reg 1 loads in d6b89d52 0d906c56 and 16d89a79 4abfb355).
// Without them a heat particle drew at the full view exposure (the BR75's prt3 18ee4639 sets the
// override at amount 0.5).
var (
	// heatSpriteConstants: 881b405d (base, alpha, palette, heatMap, heatPaletteTexture).
	heatSpriteConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 36, constInt}, {"baseTexture_texture_frameCount", 44, constInt},
		{"baseTexture_texture_transform", 48, constVector}, {"baseTextureInvert", 64, constInt},
		{"baseTextureDesaturation", 68, constFloat}, {"ALBEDO_BLACK_WHITE_POINT", 72, constInt},
		{"baseTextureBlackPoint", 76, constFloat}, {"baseTextureWhitePoint", 80, constFloat},
		{"baseTextureMidPoint", 84, constFloat}, {"applyBWPToBaseAlpha", 88, constInt},
		{"SYNC_TEXTURE_ANIM", 92, constInt}, {"alphaMap_texture_textureIndex", 96, constInt},
		{"alphaMap_texture_frameCount", 104, constInt}, {"alphaMap_texture_transform", 112, constVector},
		{"alphaMapFrameIndex", 128, constFloat}, {"alphaMapAnimationRate", 132, constFloat},
		{"useAlphaMapRed", 136, constInt}, {"alphaTextureInvert", 140, constInt},
		{"ALPHA_BLACK_WHITE_POINT", 144, constInt}, {"alphaTextureBlackPoint", 148, constFloat},
		{"alphaTextureWhitePoint", 152, constFloat}, {"alphaTextureMidPoint", 156, constFloat},
		{"paletteTexture_texture_textureIndex", 160, constInt}, {"paletteTexture_texture_frameCount", 168, constInt},
		{"heatMap_texture_textureIndex", 172, constInt}, {"heatMap_texture_frameCount", 180, constInt},
		{"heatMap_texture_transform", 192, constVector},
		{"heatPaletteTexture_texture_textureIndex", 208, constInt}, {"heatAffectsAlpha", 220, constInt},
		{"heatIntensity", 224, constFloat}, {"heatFalloff", 228, constFloat},
		{"HEAT_BLACK_WHITE_POINT", 232, constInt}, {"heatTextureBlackPoint", 236, constFloat},
		{"heatTextureWhitePoint", 240, constFloat}, {"heatTextureMidPoint", 244, constFloat},
		{"DepthFadeRange", 272, constFloat}, {"DepthFadeInvert", 276, constInt}, {"DepthFadeExponent", 280, constFloat},
	}
	// heatFlowConstants: d6b89d52 (base, alpha, palette, oflowmap, heatMap, heatPaletteTexture).
	heatFlowConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 36, constInt}, {"baseTexture_texture_frameCount", 44, constInt},
		{"baseTexture_texture_transform", 48, constVector}, {"baseTextureInvert", 64, constInt},
		{"baseTextureDesaturation", 68, constFloat}, {"ALBEDO_BLACK_WHITE_POINT", 72, constInt},
		{"baseTextureBlackPoint", 76, constFloat}, {"baseTextureWhitePoint", 80, constFloat},
		{"baseTextureMidPoint", 84, constFloat}, {"applyBWPToBaseAlpha", 88, constInt},
		{"SYNC_TEXTURE_ANIM", 92, constInt}, {"alphaMap_texture_textureIndex", 96, constInt},
		{"alphaMap_texture_frameCount", 104, constInt}, {"alphaMap_texture_transform", 112, constVector},
		{"alphaMapFrameIndex", 128, constFloat}, {"alphaMapAnimationRate", 132, constFloat},
		{"useAlphaMapRed", 136, constInt}, {"alphaTextureInvert", 140, constInt},
		{"ALPHA_BLACK_WHITE_POINT", 144, constInt}, {"alphaTextureBlackPoint", 148, constFloat},
		{"alphaTextureWhitePoint", 152, constFloat}, {"alphaTextureMidPoint", 156, constFloat},
		{"paletteTexture_texture_textureIndex", 160, constInt}, {"paletteTexture_texture_frameCount", 168, constInt},
		{"oflowmap_texture_textureIndex", 172, constInt}, {"oflowmap_texture_frameCount", 180, constInt},
		{"oflowmap_texture_transform", 192, constVector},
		{"heatMap_texture_textureIndex", 232, constInt}, {"heatMap_texture_frameCount", 240, constInt},
		{"heatMap_texture_transform", 256, constVector},
		{"heatPaletteTexture_texture_textureIndex", 272, constInt}, {"heatAffectsAlpha", 284, constInt},
		{"heatIntensity", 288, constFloat}, {"heatFalloff", 292, constFloat},
		{"HEAT_BLACK_WHITE_POINT", 296, constInt}, {"heatTextureBlackPoint", 300, constFloat},
		{"heatTextureWhitePoint", 304, constFloat}, {"heatTextureMidPoint", 308, constFloat},
		{"DepthFadeRange", 336, constFloat}, {"DepthFadeInvert", 340, constInt}, {"DepthFadeExponent", 344, constFloat},
	}
	// heatSpriteNoAlphaConstants: 16d89a79 (base, palette, heatMap, heatPaletteTexture; no alpha map,
	// alpha falls back to the base texture's own alpha channel, the existing uHasTex.x rule).
	heatSpriteNoAlphaConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 36, constInt}, {"baseTexture_texture_frameCount", 44, constInt},
		{"baseTexture_texture_transform", 48, constVector}, {"baseTextureInvert", 64, constInt},
		{"baseTextureDesaturation", 68, constFloat}, {"ALBEDO_BLACK_WHITE_POINT", 72, constInt},
		{"baseTextureBlackPoint", 76, constFloat}, {"baseTextureWhitePoint", 80, constFloat},
		{"baseTextureMidPoint", 84, constFloat}, {"applyBWPToBaseAlpha", 88, constInt},
		{"SYNC_TEXTURE_ANIM", 92, constInt},
		{"paletteTexture_texture_textureIndex", 96, constInt}, {"paletteTexture_texture_frameCount", 104, constInt},
		{"heatMap_texture_textureIndex", 108, constInt}, {"heatMap_texture_frameCount", 116, constInt},
		{"heatMap_texture_transform", 128, constVector},
		{"heatPaletteTexture_texture_textureIndex", 144, constInt}, {"heatAffectsAlpha", 156, constInt},
		{"heatIntensity", 160, constFloat}, {"heatFalloff", 164, constFloat},
		{"HEAT_BLACK_WHITE_POINT", 168, constInt}, {"heatTextureBlackPoint", 172, constFloat},
		{"heatTextureWhitePoint", 176, constFloat}, {"heatTextureMidPoint", 180, constFloat},
		{"DepthFadeRange", 208, constFloat}, {"DepthFadeInvert", 212, constInt}, {"DepthFadeExponent", 216, constFloat},
	}
	// flowCustomNamesConstants: eba5df59 (Tex_001, Color_Pallete_Tex, UV_Dist_Tex at the byte offsets
	// the flow program's baseTexture/paletteTexture/oflowmap hold elsewhere), drawn on its own
	// ProgramSelfPalette (docs/SOLVED.md "Pixel program tracer", 2026-11-22): the three textures
	// bound under the canonical names by this shader's own measured offsets, not by a hash match
	// against those names. The distortion (UV_Dist_Tex/Dist_Strength/Disrtort_Alpha) is not read:
	// the flow warp is not drawn for any flow-shaped shader (effects.js header), which collapses the
	// traced recipe's two distorted base samples into one plain read of Tex_001 at TEXCOORD0; alpha
	// is that sample's clamped red channel times vertex alpha (listing f2b501c9 lines 840, 864), and
	// the palette is read at that same value on BOTH axes through its own transform (846-859), not
	// the (index, buf[+112].z) every other palette lookup uses. Use_Alpha_For_Palette_Animation (an
	// offset into the undrawn distortion) is not read either. paletteTexture_texture_transform's
	// byte (96) is INFERRED, not measured or hash-confirmed like the rest of this list: this
	// shader's real field is named Color_Pallete_Tex_texture_transform, and neither that name nor
	// the canonical one is found by TestParticleShaderLayouts's hash check against the shader's own
	// declared parameters (checked 2026-11-22: eba5df59 cross-checks only 5 of this struct's 13
	// fields; probing the real name found none either, so this one scalar is outside what the
	// reflection-hash mechanism can confirm, not merely unattempted). 96 is the one 16-byte-aligned
	// gap left between paletteTexture_texture_frameCount (88, 4 bytes, next aligned slot 96) and
	// oflowmap (112).
	flowCustomNamesConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 44, constInt}, {"baseTexture_texture_frameCount", 52, constInt},
		{"baseTexture_texture_transform", 64, constVector},
		{"paletteTexture_texture_textureIndex", 80, constInt}, {"paletteTexture_texture_frameCount", 88, constInt},
		{"paletteTexture_texture_transform", 96, constVector}, // inferred, see comment above
		{"oflowmap_texture_textureIndex", 112, constInt},
		{"DepthFadeRange", 176, constFloat}, {"DepthFadeInvert", 180, constInt}, {"DepthFadeExponent", 184, constFloat},
	}
	// plasmaConstants: 7094f70e, drawn on ProgramSprite by role (not by name): plasmaNoiseTextureA as
	// the base/shape texture, plasmaAlphaTexture as the alpha map, plasmaPaletteTexture as the
	// palette. The palette index is |plasmaNoiseTextureA.r - plasmaNoiseTextureB.r| (docs/SOLVED.md
	// "Pixel program tracer", listing 84848ca3 lines 862, 879, confirmed 2026-11-22; the depth-fade
	// term also folded into that index, 857-877, is not read, the same way every shader's depth fade
	// is skipped here), not noise A alone. plasmaNoiseTextureB_texture_transform is not a parameter
	// this shader's `shdv` declares under that name (ShaderParameters finds no byte for it, checked
	// 2026-11-22): noise B is sampled through noise A's own transform, offset by its own slide
	// (plasmaNoiseASlideU/V, plasmaNoiseBSlideU/V), a named approximation.
	plasmaConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"texcoordRotation", 32, constInt},
		{"baseTextureInvert", 36, constInt}, {"baseTextureDesaturation", 40, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 44, constInt}, {"baseTextureBlackPoint", 48, constFloat},
		{"baseTextureWhitePoint", 52, constFloat}, {"baseTextureMidPoint", 56, constFloat},
		{"applyBWPToBaseAlpha", 60, constInt}, {"SYNC_TEXTURE_ANIM", 64, constInt},
		{"alphaMap_texture_textureIndex", 68, constInt}, {"alphaMap_texture_frameCount", 76, constInt},
		{"alphaMap_texture_transform", 80, constVector}, {"useAlphaMapRed", 96, constInt},
		{"paletteTexture_texture_textureIndex", 100, constInt}, {"paletteTexture_texture_frameCount", 108, constInt},
		{"baseTexture_texture_textureIndex", 112, constInt}, {"baseTexture_texture_frameCount", 120, constInt},
		{"baseTexture_texture_transform", 128, constVector},
		{"plasmaNoiseTextureB_texture_textureIndex", 144, constInt},
		{"plasmaNoiseTextureB_texture_frameCount", 152, constInt},
		{"plasmaNoiseASlideU", 176, constFloat}, {"plasmaNoiseASlideV", 180, constFloat},
		{"plasmaNoiseBSlideU", 184, constFloat}, {"plasmaNoiseBSlideV", 188, constFloat},
		{"plasmaValueMultiplier", 192, constFloat},
		// LOCAL-CHANGE (fix/shield-depleted-arcs): 7094f70e's two flags, bytes of its own $Globals.
		{"plasmaDepthFadeAsPaletteV", 196, constInt}, {"plasmaDistortRandomOffset", 200, constInt},
		{"DepthFadeRange", 224, constFloat}, {"DepthFadeInvert", 228, constInt}, {"DepthFadeExponent", 232, constFloat},
	}
)

// Distortion (particleShaders below: 7e36462d, 06f7d457): `DistortionStrength` and
// `DistortionExpensiveDepthTest` ahead of the usual preamble. The game's own shader writes a
// 2-channel offset into a dedicated buffer a later full-screen pass reads (confirmed: both
// containers checked write only output 0's RG and output 1's B, never a full RGBA color — a
// deferred offset-buffer technique, docs/SOLVED.md "Particle effects" part 4). The object view has
// one forward pass, not that buffer, so effects.js draws a different, simpler technique instead (the
// coordinator's, not the game's): copy the scene color before these particles draw
// (viewer3d.js sceneColorTarget), sample the copy offset by the base texture's own value times
// DistortionStrength, and composite by the particle's own alpha. Approximated, not a port.
var (
	// distortionConstants: 7e36462d, the Shock Rifle muzzle's `d0bb3fb2` (baseMap, alphaMap).
	distortionConstants = []shaderConstant{
		{"DistortionStrength", 0, constFloat}, {"texcoordRotation", 40, constInt},
		{"baseTexture_texture_textureIndex", 44, constInt}, {"baseTexture_texture_frameCount", 52, constInt},
		{"baseTexture_texture_transform", 64, constVector},
		{"alphaMap_texture_textureIndex", 80, constInt}, {"alphaMap_texture_frameCount", 88, constInt},
		{"alphaMap_texture_transform", 96, constVector}, {"useAlphaMapRed", 112, constInt},
		{"DepthFadeRange", 144, constFloat}, {"DepthFadeInvert", 148, constInt}, {"DepthFadeExponent", 152, constFloat},
	}
	// distortionBaseOnlyConstants: 06f7d457 (baseMap only, no alpha map: falls back to the base
	// texture's own alpha channel, the existing uHasTex.x rule).
	distortionBaseOnlyConstants = []shaderConstant{
		{"DistortionStrength", 0, constFloat}, {"texcoordRotation", 40, constInt},
		{"baseTexture_texture_textureIndex", 44, constInt}, {"baseTexture_texture_frameCount", 52, constInt},
		{"baseTexture_texture_transform", 64, constVector},
		{"DepthFadeRange", 96, constFloat}, {"DepthFadeInvert", 100, constInt}, {"DepthFadeExponent", 104, constFloat},
	}
)

// Reflection. Of the five shaders drawn with an environment reflection before the pixel program
// tracer, only 5c07b9ce actually samples `reflection_map` (docs/SOLVED.md "Pixel program tracer",
// 2026-11-22): it feeds a full per-material reflection-probe/parallax model (light clusters,
// screen-space probe correction) this view has no data for, so ProgramReflect keeps the existing
// approximation (effects.js REFLECT_SHADER: the object view's own room/stage environment map,
// viewer3d.js roomEnvironment/stageEnv, reflected off the particle's own view/normal varyings and
// added scaled by specularIntensity; overrideRoughness/overrideMetallic feed three.js's PMREM
// `textureCubeUV` mip selection, not this shader's own specular model). The other four
// (82b765f9, 75c777c7, b265be7d, 43cef82a) read no reflection_map at all: each binds it (named and
// slot-checked, so the tag's texture count still matches) but is now laid out on its own base
// program (sprite or flow, below) with no reflection term — they are lit particles (light clusters,
// sun, gobo shadow maps, translucence) whose lighting is not traced, so only their traced albedo
// read (base, palette, sometimes alpha) is drawn, the same named approximation as a flow shader's
// undrawn frame blend.
var (
	// reflectFlowAlphaConstants: 82b765f9 (base, alpha, palette; oflowmap and reflection_map bound
	// but unread, now laid out on ProgramSprite, core C2 — docs/SOLVED.md "Pixel program tracer").
	reflectFlowAlphaConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 36, constInt}, {"baseTexture_texture_frameCount", 44, constInt},
		{"baseTexture_texture_transform", 48, constVector}, {"baseTextureInvert", 64, constInt},
		{"baseTextureDesaturation", 68, constFloat}, {"ALBEDO_BLACK_WHITE_POINT", 72, constInt},
		{"baseTextureBlackPoint", 76, constFloat}, {"baseTextureWhitePoint", 80, constFloat},
		{"baseTextureMidPoint", 84, constFloat},
		{"alphaMap_texture_textureIndex", 96, constInt}, {"alphaMap_texture_frameCount", 104, constInt},
		{"alphaMap_texture_transform", 112, constVector}, {"useAlphaMapRed", 136, constInt},
		{"alphaTextureInvert", 140, constInt}, {"ALPHA_BLACK_WHITE_POINT", 144, constInt},
		{"alphaTextureBlackPoint", 148, constFloat}, {"alphaTextureWhitePoint", 152, constFloat},
		{"alphaTextureMidPoint", 156, constFloat},
		{"paletteTexture_texture_textureIndex", 160, constInt}, {"paletteTexture_texture_frameCount", 168, constInt},
		{"oflowmap_texture_textureIndex", 172, constInt},
		{"overrideMetallic", 232, constFloat}, {"overrideRoughness", 236, constFloat},
		{"specularIntensity", 244, constFloat}, {"reflection_map_texture_textureIndex", 248, constInt},
		{"DepthFadeRange", 272, constFloat}, {"DepthFadeInvert", 276, constInt}, {"DepthFadeExponent", 280, constFloat},
	}
	// reflectFlowConstants: 75c777c7 (base, palette; no alpha map, oflowmap and reflection_map bound
	// but unread, now laid out on ProgramFlow, core C1).
	reflectFlowConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 36, constInt}, {"baseTexture_texture_frameCount", 44, constInt},
		{"baseTexture_texture_transform", 48, constVector}, {"baseTextureInvert", 64, constInt},
		{"baseTextureDesaturation", 68, constFloat}, {"ALBEDO_BLACK_WHITE_POINT", 72, constInt},
		{"baseTextureBlackPoint", 76, constFloat}, {"baseTextureWhitePoint", 80, constFloat},
		{"baseTextureMidPoint", 84, constFloat},
		{"paletteTexture_texture_textureIndex", 96, constInt}, {"paletteTexture_texture_frameCount", 104, constInt},
		{"oflowmap_texture_textureIndex", 108, constInt},
		{"overrideMetallic", 168, constFloat}, {"overrideRoughness", 172, constFloat},
		{"specularIntensity", 180, constFloat}, {"reflection_map_texture_textureIndex", 184, constInt},
		{"DepthFadeRange", 208, constFloat}, {"DepthFadeInvert", 212, constInt}, {"DepthFadeExponent", 216, constFloat},
	}
	// reflectNormalConstants: 5c07b9ce, "a normal map" (base, palette, normalMap, reflection_map; no
	// alpha, no flow). The only one of the five that actually samples reflection_map (above); drawn
	// on ProgramReflect, the object view's environment-map approximation. normalMap itself is still
	// not read (no normal-mapped lighting on a billboard here).
	reflectNormalConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 36, constInt}, {"baseTexture_texture_frameCount", 44, constInt},
		{"baseTexture_texture_transform", 48, constVector},
		{"paletteTexture_texture_textureIndex", 96, constInt}, {"paletteTexture_texture_frameCount", 104, constInt},
		{"normalMap_texture_textureIndex", 108, constInt},
		{"overrideMetallic", 160, constFloat}, {"overrideRoughness", 164, constFloat},
		{"specularIntensity", 172, constFloat}, {"reflection_map_texture_textureIndex", 176, constInt},
		{"DepthFadeRange", 208, constFloat}, {"DepthFadeInvert", 212, constInt}, {"DepthFadeExponent", 216, constFloat},
	}
	// reflectFlowAlphaTranslucenceConstants: b265be7d (base, alpha, palette; oflowmap and
	// reflection_map bound but unread, now laid out on ProgramSprite, core C2's shape; the
	// translucence/light-cluster/sun block between flow and reflection is not read: it is a lit
	// shader whose lighting is not traced, docs/SOLVED.md "Pixel program tracer").
	reflectFlowAlphaTranslucenceConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 36, constInt}, {"baseTexture_texture_frameCount", 44, constInt},
		{"baseTexture_texture_transform", 48, constVector},
		{"alphaMap_texture_textureIndex", 96, constInt}, {"alphaMap_texture_frameCount", 104, constInt},
		{"alphaMap_texture_transform", 112, constVector}, {"useAlphaMapRed", 136, constInt},
		{"paletteTexture_texture_textureIndex", 160, constInt}, {"paletteTexture_texture_frameCount", 168, constInt},
		{"oflowmap_texture_textureIndex", 172, constInt},
		{"overrideMetallic", 232, constFloat}, {"overrideRoughness", 236, constFloat},
		{"specularIntensity", 244, constFloat}, {"reflection_map_texture_textureIndex", 284, constInt},
		{"DepthFadeRange", 320, constFloat}, {"DepthFadeInvert", 324, constInt}, {"DepthFadeExponent", 328, constFloat},
	}
	// reflectFlowNormalConstants: 43cef82a (base only; oflowmap, normalMap and reflection_map bound
	// but unread, now laid out on ProgramSprite: no alpha, no palette, color is the base texture's
	// own RGB, the existing uHasTex.y rule). A lit shader (light clusters, fresnel, sun) whose
	// lighting is not traced (docs/SOLVED.md "Pixel program tracer").
	reflectFlowNormalConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 40, constInt}, {"baseTexture_texture_frameCount", 48, constInt},
		{"baseTexture_texture_transform", 64, constVector},
		{"oflowmap_texture_textureIndex", 112, constInt},
		{"normalMap_texture_textureIndex", 168, constInt},
		{"overrideMetallic", 224, constFloat}, {"overrideRoughness", 228, constFloat},
		{"specularIntensity", 236, constFloat}, {"reflection_map_texture_textureIndex", 240, constInt},
		{"DepthFadeRange", 272, constFloat}, {"DepthFadeInvert", 276, constInt}, {"DepthFadeExponent", 280, constFloat},
	}
)

// Lit particles (particleShaders below: cd761c37, 3bdf674a), the two lit cores the pixel program
// tracer read whole (docs/SOLVED.md "Pixel program tracer"): the sprite program's albedo (cd761c37
// with alpha, heat overlay, palette; 3bdf674a with a normal map and no palette), then lighting from
// the engine's inputs the listing reads: light clusters, gobo shadow maps, air probes and the sky
// tint (engine inputs this view has no equivalent of, substituted neutral in effects.js), a sun
// term through N.L, and 3bdf674a's normal-map perturb of N through its TBN (the per-vertex
// BINORMAL0/COLOR2 tangent streams neutral-substituted). The sun is the object view's key light
// and the ambient its environment map (viewer3d.js/effects.js setSun/setEnv); effects.js LIT_SHADER
// holds the listing's per-channel math, both recipes traced (cd761c37 sun t604-t613 and heat t624-
// t626; 3bdf674a sun t620-t622/t664-t666, ambient t597-t599 and the alpha t668). NOT drawn: the
// light-cluster sums, the gobo multiply, the COLOR1 inscatter, pvExposure and the premultiplied
// alpha tail (every shader's depth fade is skipped the same way).
var (
	// litSpriteConstants: cd761c37 (base, alpha, palette, heatMap, heatPaletteTexture,
	// reflection_map; reflection_map bound but unread, the object view's environment map stands in).
	litSpriteConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat},
		{"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 36, constInt}, {"baseTexture_texture_frameCount", 44, constInt},
		{"baseTexture_texture_transform", 48, constVector}, {"baseTextureInvert", 64, constInt},
		{"baseTextureDesaturation", 68, constFloat}, {"ALBEDO_BLACK_WHITE_POINT", 72, constInt},
		{"baseTextureBlackPoint", 76, constFloat}, {"baseTextureWhitePoint", 80, constFloat},
		{"baseTextureMidPoint", 84, constFloat}, {"SYNC_TEXTURE_ANIM", 92, constInt},
		{"alphaMap_texture_textureIndex", 96, constInt}, {"alphaMap_texture_frameCount", 104, constInt},
		{"alphaMap_texture_transform", 112, constVector}, {"alphaMapFrameIndex", 128, constFloat},
		{"alphaMapAnimationRate", 132, constFloat}, {"useAlphaMapRed", 136, constInt},
		{"alphaTextureInvert", 140, constInt}, {"ALPHA_BLACK_WHITE_POINT", 144, constInt},
		{"alphaTextureBlackPoint", 148, constFloat}, {"alphaTextureWhitePoint", 152, constFloat},
		{"alphaTextureMidPoint", 156, constFloat},
		{"paletteTexture_texture_textureIndex", 160, constInt}, {"paletteTexture_texture_frameCount", 168, constInt},
		{"overrideMetallic", 172, constFloat}, {"overrideRoughness", 176, constFloat}, {"nonMetalIor", 180, constFloat},
		{"heatMap_texture_textureIndex", 188, constInt}, {"heatMap_texture_frameCount", 196, constInt},
		{"heatMap_texture_transform", 200, constVector},
		{"heatPaletteTexture_texture_textureIndex", 224, constInt}, {"heatPaletteTexture_texture_frameCount", 232, constInt},
		{"heatAffectsAlpha", 236, constInt}, {"heatIntensity", 240, constFloat}, {"heatFalloff", 244, constFloat},
		{"HEAT_BLACK_WHITE_POINT", 248, constInt}, {"heatTextureBlackPoint", 252, constFloat},
		{"heatTextureWhitePoint", 256, constFloat}, {"heatTextureMidPoint", 260, constFloat},
		{"reflection_map_texture_textureIndex", 264, constInt},
		{"DepthFadeRange", 288, constFloat}, {"DepthFadeInvert", 292, constInt}, {"DepthFadeExponent", 296, constFloat},
	}
	// litNormalConstants: 3bdf674a (base, normalMap, reflection_map; reflection_map bound but
	// unread, the environment map stands in; color from the base's own RGB, singleChannelColor
	// takes R for color and G for alpha).
	litNormalConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat},
		{"texcoordRotation", 32, constInt}, {"singleChannelColor", 36, constInt},
		{"baseTexture_texture_textureIndex", 40, constInt}, {"baseTexture_texture_frameCount", 48, constInt},
		{"baseTexture_texture_transform", 52, constVector}, {"baseTextureInvert", 80, constInt},
		{"baseTextureDesaturation", 84, constFloat}, {"ALBEDO_BLACK_WHITE_POINT", 88, constInt},
		{"baseTextureBlackPoint", 92, constFloat}, {"baseTextureWhitePoint", 96, constFloat},
		{"baseTextureMidPoint", 100, constFloat}, {"applyBWPToBaseAlpha", 104, constInt},
		{"SYNC_TEXTURE_ANIM", 108, constInt},
		{"normalMap_texture_textureIndex", 112, constInt}, {"normalMap_texture_frameCount", 120, constInt},
		{"normalMap_texture_transform", 124, constVector}, {"flipNormalMapY", 144, constInt},
		{"normalMapFrameIndex", 148, constFloat}, {"normalMapAnimationRate", 152, constFloat},
		{"normalMapStrength", 156, constFloat},
		{"overrideMetallic", 160, constFloat}, {"overrideRoughness", 164, constFloat},
		{"nonMetalIor", 168, constFloat}, {"specularIntensity", 172, constFloat},
		{"reflection_map_texture_textureIndex", 176, constInt},
		{"DepthFadeRange", 208, constFloat}, {"DepthFadeInvert", 212, constInt}, {"DepthFadeExponent", 216, constFloat},
	}
)

// Two node-graph shaders the pixel program tracer read whole (docs/SOLVED.md "Pixel program
// tracer"; constants at the bytes of their own `$Globals`, the listing's buffer definitions). Both
// end in the same dissolve: with dissolve_uv, alpha is cut to 0 where 0.02 - frame + 0.96 v < 0 (the
// program divides by a literal 0.0 and saturates, a hard step), frame the particle's own.
//
// Mask (688fd991, program 8149a283): one texture, Mask_Tex, read at layer 0 through its transform
// (bound here as baseTexture). Each channel is raised to its power and scaled: frame R, logo G,
// tertiary B. color = max(Logo_Color logo + Frame_Color frame + Tertiary_Color tertiary,
// Fill_Color Fill_Mult) times the vertex color; alpha = sat(dissolve sat(max(sat(logo) +
// sat(frame) + sat(tertiary), Fill_Mult))) times the vertex alpha.
//
// Gradient (f0e27dfa, program be5272ad): no texture. g = sat((1 - v)^grad_mask_Pow); color =
// lerp(grad_color_bot grad_bot_mult, grad_color_top grad_top_mult, g) times the vertex color;
// alpha = sat(dissolve sat(lerp(sat(bottom.r), sat(top.r), g))) times the vertex alpha (the
// colors' red channel is the graph's opacity).
var (
	maskConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 36, constInt}, {"baseTexture_texture_frameCount", 44, constInt},
		{"baseTexture_texture_transform", 48, constVector},
		{"Mask_Frame_Pow", 64, constFloat}, {"Mask_Frame_Mult", 68, constFloat}, {"Mask_Logo_Pow", 72, constFloat},
		{"Mask_Tertiary_Pow", 76, constFloat}, {"Mask_Logo_Mult", 80, constFloat}, {"Frame_Color", 84, constVector3},
		{"Logo_Color", 96, constVector3}, {"Fill_Mult", 108, constFloat}, {"Fill_Color", 112, constVector3},
		{"dissolve_uv", 124, constInt}, {"Mask_Tertiary_Mult", 128, constFloat}, {"Tertiary_Color", 132, constVector3},
		{"DepthFadeRange", 160, constFloat}, {"DepthFadeInvert", 164, constInt}, {"DepthFadeExponent", 168, constFloat},
	}
	gradientConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"texcoordRotation", 32, constInt}, {"dissolve_uv", 36, constInt},
		{"grad_mask_Pow", 40, constFloat}, {"grad_color_top", 48, constVector3}, {"grad_top_mult", 60, constFloat},
		{"grad_color_bot", 64, constVector3}, {"grad_bot_mult", 76, constFloat},
		{"DepthFadeRange", 96, constFloat}, {"DepthFadeInvert", 100, constInt}, {"DepthFadeExponent", 104, constFloat},
	}
)

// Tint (particleShaders below: 2aed88e9), read from its forward pixel program 973ee95d (docs/
// SOLVED.md "Pixel program tracer", 2026-11-22): one texture Tex_01 sampled at a per-particle
// random UV offset (tex01_randomizeUVs times the particle's own random buf[+32].y) through no
// transform (Tex_01_texture_transform is not a parameter this shader's `shdv` declares, so an
// identity transform, a named approximation), its red raised to Tex_01_Pow, scaled by Tex_01_Mult
// and faded per frame (the particle's own frame, frac(particle buffer +64 .z + .w)) to t2; a
// per-particle random tint t3 = (tint_mult_max - tint_mult_min) * rand.x * randomMult +
// tint_mult_min and a per-channel tintC = (tint_max - tint_min) * rand.y * randomColor +
// tint_min; color = (t2 * (t3 * tintC - 1) + 1) * the vertex color, alpha the vertex alpha (the
// recipe's buf[+112] alpha black/white remap is the emitter-level remap effects-model.js already
// applies). Not drawn: the depth fade, the COLOR1 inscatter, the exposure tail and the
// premultiplied alpha.
var (
	tintConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"premultiplied_alpha_scale", 8, constFloat},
		{"do_unpremultiply_alpha", 12, constInt}, {"DepthFadeAsVCoord", 16, constInt},
		{"writeLightingIntensity", 20, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt}, {"randomColor", 36, constInt},
		{"tint_min", 48, constVector}, {"tint_max", 64, constVector},
		{"Tex_01_texture_textureIndex", 76, constInt}, {"Tex_01_texture_frameCount", 84, constInt},
		{"tex01_randomizeUVs", 112, constInt}, {"Tex_01_Pow", 116, constFloat}, {"Tex_01_Mult", 120, constFloat},
		{"randomMult", 124, constInt}, {"tint_mult_min", 128, constFloat}, {"tint_mult_max", 132, constFloat},
		{"DepthFadeRange", 160, constFloat}, {"DepthFadeInvert", 164, constInt}, {"DepthFadeExponent", 168, constFloat},
	}
)

// Lit particles (0aa8d668, 3b1b7faf, 4c6ff8c5, ece67da0, 25691f15), the remaining lit shaders the
// pixel program tracer read whole (docs/SOLVED.md "Pixel program tracer"). Each is drawn on
// ProgramLit, the object view's sun and ambient standing in for the engine's lighting (light
// clusters, gobo shadow maps, air probes, cloud shadows all neutral-substituted in effects.js).
//
// 0aa8d668: base, alpha, oflowmap, reflection_map (reflection_map bound but unread, the env map
// stands in; oflowmap bound but the flow warp is not drawn for any flow-shaped shader).
// 3b1b7faf: base, palette, normalMap, uvDistortionMap, reflection_map (uvDistortionMap bound but
// unread, no flow warp; reflection_map same as 0aa8d668).
// 4c6ff8c5: base, oflowmap, heatMap, heatPaletteTexture, reflection_map (oflowmap unread, flow warp
// not drawn; heat overlay same as 881b405d).
// ece67da0: base, oflowmap, normalMap, heatMap, heatPaletteTexture, reflection_map (oflowmap unread;
// normal map same as 3bdf674a; heat overlay same as 881b405d).
// 25691f15: base, normalMap, reflection_map (same shape as 3bdf674a).
var (
	litFlowAlphaConstants = []shaderConstant{ // 0aa8d668
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat},
		{"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 40, constInt}, {"baseTexture_texture_frameCount", 48, constInt},
		{"baseTextureInvert", 80, constInt}, {"baseTextureDesaturation", 84, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 88, constInt}, {"baseTextureBlackPoint", 92, constFloat},
		{"baseTextureWhitePoint", 96, constFloat}, {"baseTextureMidPoint", 100, constFloat},
		{"SYNC_TEXTURE_ANIM", 108, constInt},
		{"alphaMap_texture_textureIndex", 112, constInt}, {"alphaMap_texture_frameCount", 120, constInt},
		{"alphaMapFrameIndex", 144, constFloat}, {"alphaMapAnimationRate", 148, constFloat},
		{"useAlphaMapRed", 152, constInt}, {"alphaTextureInvert", 156, constInt},
		{"ALPHA_BLACK_WHITE_POINT", 160, constInt}, {"alphaTextureBlackPoint", 164, constFloat},
		{"alphaTextureWhitePoint", 168, constFloat}, {"alphaTextureMidPoint", 172, constFloat},
		{"oflowmap_texture_textureIndex", 176, constInt}, {"oflowmap_texture_frameCount", 184, constInt},
		{"overrideMetallic", 232, constFloat}, {"overrideRoughness", 236, constFloat}, {"nonMetalIor", 240, constFloat},
		{"reflection_map_texture_textureIndex", 284, constInt},
		{"DepthFadeRange", 320, constFloat}, {"DepthFadeInvert", 324, constInt}, {"DepthFadeExponent", 328, constFloat},
	}
	litPaletteNormalDistortionConstants = []shaderConstant{ // 3b1b7faf
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat},
		{"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 88, constInt}, {"baseTexture_texture_frameCount", 96, constInt},
		{"baseTextureInvert", 160, constInt}, {"baseTextureDesaturation", 164, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 168, constInt}, {"baseTextureBlackPoint", 172, constFloat},
		{"baseTextureWhitePoint", 176, constFloat}, {"baseTextureMidPoint", 180, constFloat},
		{"applyBWPToBaseAlpha", 184, constInt},
		{"paletteTexture_texture_textureIndex", 192, constInt}, {"paletteTexture_texture_frameCount", 200, constInt},
		{"normalMap_texture_textureIndex", 208, constInt}, {"normalMap_texture_frameCount", 216, constInt},
		{"uvDistortionMap_texture_textureIndex", 132, constInt}, {"uvDistortionMap_texture_frameCount", 140, constInt},
		{"overrideMetallic", 260, constFloat}, {"overrideRoughness", 264, constFloat}, {"nonMetalIor", 268, constFloat},
		{"reflection_map_texture_textureIndex", 312, constInt},
		{"DepthFadeRange", 336, constFloat}, {"DepthFadeInvert", 340, constInt}, {"DepthFadeExponent", 344, constFloat},
	}
	litFlowHeatConstants = []shaderConstant{ // 4c6ff8c5
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat},
		{"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 40, constInt}, {"baseTexture_texture_frameCount", 48, constInt},
		{"baseTextureInvert", 80, constInt}, {"baseTextureDesaturation", 84, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 88, constInt}, {"baseTextureBlackPoint", 92, constFloat},
		{"baseTextureWhitePoint", 96, constFloat}, {"baseTextureMidPoint", 100, constFloat},
		{"applyBWPToBaseAlpha", 104, constInt},
		{"oflowmap_texture_textureIndex", 112, constInt}, {"oflowmap_texture_frameCount", 120, constInt},
		{"nonMetalIor", 176, constFloat},
		{"heatMap_texture_textureIndex", 184, constInt}, {"heatMap_texture_frameCount", 192, constInt},
		{"heatPaletteTexture_texture_textureIndex", 224, constInt}, {"heatPaletteTexture_texture_frameCount", 232, constInt},
		{"heatAffectsAlpha", 236, constInt}, {"heatIntensity", 240, constFloat}, {"heatFalloff", 244, constFloat},
		{"HEAT_BLACK_WHITE_POINT", 248, constInt}, {"heatTextureBlackPoint", 252, constFloat},
		{"heatTextureWhitePoint", 256, constFloat}, {"heatTextureMidPoint", 260, constFloat},
		{"overrideMetallic", 168, constFloat}, {"overrideRoughness", 172, constFloat},
		{"reflection_map_texture_textureIndex", 264, constInt},
		{"DepthFadeRange", 288, constFloat}, {"DepthFadeInvert", 292, constInt}, {"DepthFadeExponent", 296, constFloat},
	}
	litFlowNormalHeatConstants = []shaderConstant{ // ece67da0
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat},
		{"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 40, constInt}, {"baseTexture_texture_frameCount", 48, constInt},
		{"baseTextureInvert", 80, constInt}, {"baseTextureDesaturation", 84, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 88, constInt}, {"baseTextureBlackPoint", 92, constFloat},
		{"baseTextureWhitePoint", 96, constFloat}, {"baseTextureMidPoint", 100, constFloat},
		{"applyBWPToBaseAlpha", 104, constInt}, {"SYNC_TEXTURE_ANIM", 108, constInt},
		{"oflowmap_texture_textureIndex", 112, constInt}, {"oflowmap_texture_frameCount", 120, constInt},
		{"normalMap_texture_textureIndex", 168, constInt}, {"normalMap_texture_frameCount", 176, constInt},
		{"overrideMetallic", 224, constFloat}, {"overrideRoughness", 228, constFloat}, {"nonMetalIor", 232, constFloat},
		{"heatMap_texture_textureIndex", 240, constInt}, {"heatMap_texture_frameCount", 248, constInt},
		{"heatPaletteTexture_texture_textureIndex", 272, constInt}, {"heatPaletteTexture_texture_frameCount", 280, constInt},
		{"heatAffectsAlpha", 284, constInt}, {"heatIntensity", 288, constFloat}, {"heatFalloff", 292, constFloat},
		{"HEAT_BLACK_WHITE_POINT", 296, constInt}, {"heatTextureBlackPoint", 300, constFloat},
		{"heatTextureWhitePoint", 304, constFloat}, {"heatTextureMidPoint", 308, constFloat},
		{"reflection_map_texture_textureIndex", 312, constInt},
		{"DepthFadeRange", 336, constFloat}, {"DepthFadeInvert", 340, constInt}, {"DepthFadeExponent", 344, constFloat},
	}
	litNormalOnlyConstants = []shaderConstant{ // 25691f15
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat},
		{"texcoordRotation", 32, constInt},
		{"baseTexture_texture_textureIndex", 40, constInt}, {"baseTexture_texture_frameCount", 48, constInt},
		{"baseTextureInvert", 80, constInt}, {"baseTextureDesaturation", 84, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 88, constInt}, {"baseTextureBlackPoint", 92, constFloat},
		{"baseTextureWhitePoint", 96, constFloat}, {"baseTextureMidPoint", 100, constFloat},
		{"applyBWPToBaseAlpha", 104, constInt}, {"SYNC_TEXTURE_ANIM", 108, constInt},
		{"normalMap_texture_textureIndex", 112, constInt}, {"normalMap_texture_frameCount", 120, constInt},
		{"nonMetalIor", 208, constFloat},
		{"overrideMetallic", 220, constFloat}, {"overrideRoughness", 224, constFloat},
		{"reflection_map_texture_textureIndex", 216, constInt},
		{"DepthFadeRange", 240, constFloat}, {"DepthFadeInvert", 244, constInt}, {"DepthFadeExponent", 248, constFloat},
	}
)

// LOCAL-CHANGE (infinite-theater-3d, onyx nit-rain): the six Recharge lit layouts below, their
// comment and their particleShaders entries are ported verbatim from infinite-library
// particle_look.go:732-997 and :1247-1252, so 41fb083d's third system 6a89ea98 (9d637765) and
// the other Recharge systems they name export. "effects.js" in the comment is the viewer's
// particleDraw3d.ts here.
// Six more lit particle shaders (552a3653, 473c296e, 2e926792, 9d637765, 1d7dea76, 32b3bcfd), found
// on the "Recharge" map's own `effe`/`prt3` tags (P2 of the Recharge effects pass, 2026-11-26:
// docs/research/dam-pool-mesh-particles.md "P2: shader layout gaps"). Each failed with
// ErrShaderNotLaidOut ("texture N at slot S names no texture a program reads") because its real
// texture names (flowMap, a second name for the role effects.js already treats as an unread flow
// map; or a mesh+lit combination derivedLayout's 5-name candidate list does not try) are outside
// derivedLayout's candidates. All six carry the lit family's own preamble
// (writeLightingIntensity/useExposureOverride/exposureAmount at bytes 20/24/28, confirmed by DXC
// `-dumpbin -Fc` of each one's own pixel program, %TEMP%\infinite-library-dxc\<shdv>_<shbc>_pixel.txt),
// so each is laid out on ProgramLit, matching the existing lit-mesh family (3b1b7faf, 0aa8d668,
// 4c6ff8c5, ece67da0) rather than ProgramHeat/ProgramMesh: effects.js's `lit` branch already reads
// heatMap/heatPaletteTexture (materialOf: `heat || lit ? tex('heatMap') : null`) and already binds
// uvDistortionMap/reflection_map unread for ProgramLit (3b1b7faf's own entry below), so none of
// these six needed a new effects.js code path, only new particleShaders/shaderConstant entries.
//
// 552a3653 (systems 836f04d9/3c237662/5b205796/5d5e9b2c on effects 012461ea/bf542bb5/748cde43/
// cb44c6a8) and 32b3bcfd (system 13bf53c4 on effect cb44c6a8) are both base modules (common-rtx-
// new.module), fully DXC-dumped and CONFIRMED byte-for-byte, including the pixel program's own
// Sample() instructions (dxc listing lines ~820-1200): 552a3653 samples all 4 of base, alphaMap,
// heatMap and heatPaletteTexture unconditionally (no uHasTex-style gate beyond the one effects.js
// already has for heat: `heat && (!heatMap || !heatPalette)`). 32b3bcfd adds one more texture
// between alphaMap and heatMap, declared as `flowMap_texture_textureIndex` (not the canonical
// `oflowmap` name derivedLayout's candidate list knows) — sampled twice at nearby instructions (a
// UV-distortion read, the same role effects.js already treats as unread for every other
// `oflowmap`-named shader, docs/SOLVED.md "Pixel program tracer": "its reads only move the base's
// and alpha map's coordinates, the flow warp and frame blend no program draws"); bound here for
// texture-count bookkeeping only, not read by any effects.js code path.
//
// 1d7dea76 (system f51ecc35 on effect 360b09b4) and 9d637765 (system 6a89ea98 on effect 41fb083d)
// are also base modules (globals-rtx-new.module / common-rtx-new.module), fully DXC-dumped and
// CONFIRMED: both are the mesh-shaped lit family (basemapSlideU.. distortion preamble, matching
// 3b1b7faf's own shape) with a translucence block (1d7dea76) or a normalMap (9d637765) where
// 3b1b7faf has palette; both samples confirm base/uvDistortionMap/alphaMap[/normalMap] are read and
// reflection_map is not (the same "only 5c07b9ce samples reflection_map" finding already
// established for the other four reflect-family entries below).
//
// 473c296e (system 06f0c084 on effect adcaa535) and 2e926792 (system 1f42800e on effect e5acbd74)
// live only in the Recharge map's own module (any/levels/multi/sgh_blueprint/sgh_blueprint-rtx-
// new.module and its pc sibling), outside this harness's default DXC census scope, so they were NOT
// DXC-dumped this pass. Their texture roles and bytes (textureIndex/samplerIndex/frameCount for
// every texture, the DepthFade triple, and the lit/translucence/fresnel scalar markers named in
// each struct below) are each individually CONFIRMED the same way every "declared parameter" check
// in this codebase is: `Game.ShaderParameters` read back the shader's own declared StringID->byte
// map and matched each name's hash at the exact byte this struct claims (research harness,
// zz_p2_diag_gamefiles_test.go, deleted after use). The remaining scalar fields these two structs
// list (the ones with no texture or marker role, e.g. basemapSlideV/fresnelPower/specularIntensity)
// are INFERRED, not individually hash-checked: they fill the identical byte gaps the four
// DXC-confirmed siblings above fill with the same-named fields, which is the only place this
// shader-generator family's field order is known to vary from.
var (
	// litSpriteHeatConstants: 552a3653 (base, alphaMap, heatMap, heatPaletteTexture; no palette — a
	// lit sprite+heat shader, CONFIRMED by DXC dump 552a3653_5993f233_pixel.txt).
	litSpriteHeatConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat},
		{"texcoordRotation", 32, constInt}, {"singleChannelColor", 36, constInt},
		{"baseTexture_texture_textureIndex", 40, constInt}, {"baseTexture_texture_frameCount", 48, constInt},
		{"baseTexture_texture_transform", 64, constVector},
		{"baseTextureInvert", 80, constInt}, {"baseTextureDesaturation", 84, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 88, constInt}, {"baseTextureBlackPoint", 92, constFloat},
		{"baseTextureWhitePoint", 96, constFloat}, {"baseTextureMidPoint", 100, constFloat},
		{"applyBWPToBaseAlpha", 104, constInt}, {"SYNC_TEXTURE_ANIM", 108, constInt},
		{"alphaMap_texture_textureIndex", 112, constInt}, {"alphaMap_texture_frameCount", 120, constInt},
		{"alphaMap_texture_transform", 128, constVector},
		{"alphaMapFrameIndex", 144, constFloat}, {"alphaMapAnimationRate", 148, constFloat},
		{"useAlphaMapRed", 152, constInt}, {"alphaTextureInvert", 156, constInt},
		{"ALPHA_BLACK_WHITE_POINT", 160, constInt}, {"alphaTextureBlackPoint", 164, constFloat},
		{"alphaTextureWhitePoint", 168, constFloat}, {"alphaTextureMidPoint", 172, constFloat},
		{"heatMap_texture_textureIndex", 176, constInt}, {"heatMap_texture_frameCount", 184, constInt},
		{"heatMap_texture_transform", 192, constVector},
		{"heatPaletteTexture_texture_textureIndex", 208, constInt}, {"heatPaletteTexture_texture_frameCount", 216, constInt},
		{"heatAffectsAlpha", 220, constInt}, {"heatIntensity", 224, constFloat}, {"heatFalloff", 228, constFloat},
		{"HEAT_BLACK_WHITE_POINT", 232, constInt}, {"heatTextureBlackPoint", 236, constFloat},
		{"heatTextureWhitePoint", 240, constFloat}, {"heatTextureMidPoint", 244, constFloat},
		{"DepthFadeRange", 272, constFloat}, {"DepthFadeInvert", 276, constInt}, {"DepthFadeExponent", 280, constFloat},
	}
	// litSpriteFlowHeatConstants: 32b3bcfd (base, alphaMap, flowMap, heatMap, heatPaletteTexture;
	// CONFIRMED by DXC dump 32b3bcfd_5953bf97_pixel.txt). flowMap is sampled (twice, a UV-distortion
	// read of base/alpha coordinates — the same role every other `oflowmap`-named shader already
	// has, unread by effects.js) but under a genuinely different declared name, outside
	// derivedLayout's candidates; named literally here rather than aliased to "oflowmap" so the
	// hash check against this shader's own declared parameters still passes.
	litSpriteFlowHeatConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat},
		{"texcoordRotation", 32, constInt}, {"singleChannelColor", 36, constInt},
		{"baseTexture_texture_textureIndex", 40, constInt}, {"baseTexture_texture_frameCount", 48, constInt},
		{"baseTexture_texture_transform", 64, constVector},
		{"baseTextureInvert", 80, constInt}, {"baseTextureDesaturation", 84, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 88, constInt}, {"baseTextureBlackPoint", 92, constFloat},
		{"baseTextureWhitePoint", 96, constFloat}, {"baseTextureMidPoint", 100, constFloat},
		{"applyBWPToBaseAlpha", 104, constInt}, {"SYNC_TEXTURE_ANIM", 108, constInt},
		{"alphaMap_texture_textureIndex", 112, constInt}, {"alphaMap_texture_frameCount", 120, constInt},
		{"alphaMap_texture_transform", 128, constVector},
		{"alphaMapFrameIndex", 144, constFloat}, {"alphaMapAnimationRate", 148, constFloat},
		{"useAlphaMapRed", 152, constInt}, {"alphaTextureInvert", 156, constInt},
		{"ALPHA_BLACK_WHITE_POINT", 160, constInt}, {"alphaTextureBlackPoint", 164, constFloat},
		{"alphaTextureWhitePoint", 168, constFloat}, {"alphaTextureMidPoint", 172, constFloat},
		{"fresnelIntensity", 176, constFloat}, {"fresnelPower", 180, constFloat},
		{"opacityMin", 184, constFloat}, {"fresnelInvert", 188, constInt},
		{"flowMap_texture_textureIndex", 192, constInt}, {"flowMap_texture_frameCount", 200, constInt},
		{"flowMap_texture_transform", 208, constVector},
		{"flowStrength", 252, constFloat},
		{"heatMap_texture_textureIndex", 256, constInt}, {"heatMap_texture_frameCount", 264, constInt},
		{"heatMap_texture_transform", 272, constVector},
		{"heatPaletteTexture_texture_textureIndex", 288, constInt}, {"heatPaletteTexture_texture_frameCount", 296, constInt},
		{"heatAffectsAlpha", 300, constInt}, {"heatIntensity", 304, constFloat}, {"heatFalloff", 308, constFloat},
		{"HEAT_BLACK_WHITE_POINT", 312, constInt}, {"heatTextureBlackPoint", 316, constFloat},
		{"heatTextureWhitePoint", 320, constFloat}, {"heatTextureMidPoint", 324, constFloat},
		{"DepthFadeRange", 352, constFloat}, {"DepthFadeInvert", 356, constInt}, {"DepthFadeExponent", 360, constFloat},
	}
	// litMeshAlphaTranslucentReflectConstants: 1d7dea76 (base, uvDistortionMap, alphaMap,
	// reflection_map; CONFIRMED by DXC dump 1d7dea76_4a44710c_pixel.txt; reflection_map bound but not
	// sampled, matching the reflection family below).
	litMeshAlphaTranslucentReflectConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"basemapSlideU", 36, constFloat}, {"basemapSlideV", 40, constFloat}, {"basemapScaleU", 44, constFloat},
		{"basemapScaleV", 48, constFloat}, {"basemapScaleRateU", 52, constFloat}, {"basemapScaleRateV", 56, constFloat},
		{"basemapRotationRate", 60, constFloat}, {"basemapRandomOffset", 64, constInt},
		{"uvDistortionMapSlideU", 68, constFloat}, {"uvDistortionMapSlideV", 72, constFloat},
		{"uvDistortionRandomOffset", 76, constInt}, {"baseMapUseScrollingUV", 80, constInt},
		{"distortionMapIsZeroCentered", 84, constInt}, {"singleChannelColor", 88, constInt},
		{"baseTexture_texture_textureIndex", 92, constInt}, {"baseTexture_texture_frameCount", 100, constInt},
		{"baseTexture_texture_transform", 112, constVector},
		{"baseMapUVDistortionStrength", 128, constFloat}, {"uvDistortionMap_texture_textureIndex", 132, constInt},
		{"uvDistortionMap_texture_frameCount", 140, constInt}, {"uvDistortionMap_texture_transform", 144, constVector},
		{"baseTextureInvert", 160, constInt}, {"baseTextureDesaturation", 164, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 168, constInt}, {"baseTextureBlackPoint", 172, constFloat},
		{"baseTextureWhitePoint", 176, constFloat}, {"baseTextureMidPoint", 180, constFloat},
		{"applyBWPToBaseAlpha", 184, constInt}, {"SYNC_TEXTURE_ANIM", 188, constInt},
		{"alphaMapUseScrollingUV", 192, constInt}, {"alphaMap_texture_textureIndex", 196, constInt},
		{"alphaMap_texture_frameCount", 204, constInt}, {"alphaMap_texture_transform", 208, constVector},
		{"alphaMapUVDistortionStrength", 224, constFloat}, {"alphaMapFrameIndex", 228, constFloat},
		{"alphaMapAnimationRate", 232, constFloat}, {"useAlphaMapRed", 236, constInt},
		{"alphaTextureInvert", 240, constInt}, {"ALPHA_BLACK_WHITE_POINT", 244, constInt},
		{"alphaTextureBlackPoint", 248, constFloat}, {"alphaTextureWhitePoint", 252, constFloat},
		{"alphaTextureMidPoint", 256, constFloat},
		{"overrideMetallic", 260, constFloat}, {"overrideRoughness", 264, constFloat}, {"nonMetalIor", 268, constFloat},
		{"specularIntensity", 272, constFloat}, {"translucenceAffectsAlpha", 276, constInt},
		{"translucenceMaskValue", 280, constFloat}, {"translucenceIntensity", 284, constFloat},
		{"translucenceMin", 288, constFloat}, {"translucenceAngleFadeInBegin", 292, constFloat},
		{"translucenceAngleFadeInEnd", 296, constFloat}, {"invertTranslucenceMask", 300, constInt},
		{"translucenceWrapAroundValue", 304, constFloat}, {"translucenceBackLitScalar", 308, constFloat},
		{"reflection_map_texture_textureIndex", 312, constInt},
		{"DepthFadeRange", 336, constFloat}, {"DepthFadeInvert", 340, constInt}, {"DepthFadeExponent", 344, constFloat},
	}
	// litMeshAlphaNormalReflectConstants: 9d637765 (base, uvDistortionMap, alphaMap, normalMap,
	// reflection_map; CONFIRMED by DXC dump 9d637765_5cf40d1e_pixel.txt; reflection_map bound but not
	// sampled).
	litMeshAlphaNormalReflectConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"basemapSlideU", 36, constFloat}, {"basemapSlideV", 40, constFloat}, {"basemapScaleU", 44, constFloat},
		{"basemapScaleV", 48, constFloat}, {"basemapScaleRateU", 52, constFloat}, {"basemapScaleRateV", 56, constFloat},
		{"basemapRotationRate", 60, constFloat}, {"basemapRandomOffset", 64, constInt},
		{"uvDistortionMapSlideU", 68, constFloat}, {"uvDistortionMapSlideV", 72, constFloat},
		{"uvDistortionRandomOffset", 76, constInt}, {"baseMapUseScrollingUV", 80, constInt},
		{"distortionMapIsZeroCentered", 84, constInt}, {"singleChannelColor", 88, constInt},
		{"baseTexture_texture_textureIndex", 92, constInt}, {"baseTexture_texture_frameCount", 100, constInt},
		{"baseTexture_texture_transform", 112, constVector},
		{"baseMapUVDistortionStrength", 128, constFloat}, {"uvDistortionMap_texture_textureIndex", 132, constInt},
		{"uvDistortionMap_texture_frameCount", 140, constInt}, {"uvDistortionMap_texture_transform", 144, constVector},
		{"baseTextureInvert", 160, constInt}, {"baseTextureDesaturation", 164, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 168, constInt}, {"baseTextureBlackPoint", 172, constFloat},
		{"baseTextureWhitePoint", 176, constFloat}, {"baseTextureMidPoint", 180, constFloat},
		{"applyBWPToBaseAlpha", 184, constInt}, {"SYNC_TEXTURE_ANIM", 188, constInt},
		{"alphaMapUseScrollingUV", 192, constInt}, {"alphaMap_texture_textureIndex", 196, constInt},
		{"alphaMap_texture_frameCount", 204, constInt}, {"alphaMap_texture_transform", 208, constVector},
		{"alphaMapUVDistortionStrength", 224, constFloat}, {"alphaMapFrameIndex", 228, constFloat},
		{"alphaMapAnimationRate", 232, constFloat}, {"useAlphaMapRed", 236, constInt},
		{"alphaTextureInvert", 240, constInt}, {"ALPHA_BLACK_WHITE_POINT", 244, constInt},
		{"alphaTextureBlackPoint", 248, constFloat}, {"alphaTextureWhitePoint", 252, constFloat},
		{"alphaTextureMidPoint", 256, constFloat},
		{"normalMapUseScrollingUV", 260, constInt}, {"normalMap_texture_textureIndex", 264, constInt},
		{"normalMap_texture_frameCount", 272, constInt}, {"normalMap_texture_transform", 288, constVector},
		{"normalMapUVDistortionStrength", 304, constFloat}, {"flipNormalMapY", 308, constInt},
		{"normalMapFrameIndex", 312, constFloat}, {"normalMapAnimationRate", 316, constFloat},
		{"normalMapStrength", 320, constFloat},
		{"overrideMetallic", 324, constFloat}, {"overrideRoughness", 328, constFloat}, {"nonMetalIor", 332, constFloat},
		{"specularIntensity", 336, constFloat},
		{"reflection_map_texture_textureIndex", 340, constInt},
		{"DepthFadeRange", 368, constFloat}, {"DepthFadeInvert", 372, constInt}, {"DepthFadeExponent", 376, constFloat},
	}
	// litMeshPaletteReflectConstants: 473c296e (base, uvDistortionMap, alphaMap, paletteTexture,
	// reflection_map). Map-local (any/levels/multi/sgh_blueprint); the texture/marker bytes below are
	// each individually CONFIRMED via Game.ShaderParameters (the declared-parameter hash check), the
	// remaining scalar fields INFERRED by the same byte-gap template litMeshAlphaTranslucentReflectConstants
	// and litMeshAlphaNormalReflectConstants above confirm for this shader-generator family.
	litMeshPaletteReflectConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"basemapSlideU", 36, constFloat}, {"basemapSlideV", 40, constFloat}, {"basemapScaleU", 44, constFloat},
		{"basemapScaleV", 48, constFloat}, {"basemapScaleRateU", 52, constFloat}, {"basemapScaleRateV", 56, constFloat},
		{"basemapRotationRate", 60, constFloat}, {"basemapRandomOffset", 64, constInt},
		{"uvDistortionMapSlideU", 68, constFloat}, {"uvDistortionMapSlideV", 72, constFloat},
		{"uvDistortionRandomOffset", 76, constInt}, {"baseMapUseScrollingUV", 80, constInt},
		{"distortionMapIsZeroCentered", 84, constInt},
		{"baseTexture_texture_textureIndex", 88, constInt}, {"baseTexture_texture_frameCount", 96, constInt},
		{"baseTexture_texture_transform", 112, constVector},
		{"baseMapUVDistortionStrength", 128, constFloat}, {"uvDistortionMap_texture_textureIndex", 132, constInt},
		{"uvDistortionMap_texture_frameCount", 140, constInt}, {"uvDistortionMap_texture_transform", 144, constVector},
		{"baseTextureInvert", 160, constInt}, {"baseTextureDesaturation", 164, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 168, constInt}, {"baseTextureBlackPoint", 172, constFloat},
		{"baseTextureWhitePoint", 176, constFloat}, {"baseTextureMidPoint", 180, constFloat},
		{"applyBWPToBaseAlpha", 184, constInt}, {"SYNC_TEXTURE_ANIM", 188, constInt},
		{"alphaMapUseScrollingUV", 192, constInt}, {"alphaMap_texture_textureIndex", 196, constInt},
		{"alphaMap_texture_frameCount", 204, constInt}, {"alphaMap_texture_transform", 208, constVector},
		{"alphaMapUVDistortionStrength", 224, constFloat}, {"alphaMapFrameIndex", 228, constFloat},
		{"alphaMapAnimationRate", 232, constFloat}, {"useAlphaMapRed", 236, constInt},
		{"alphaTextureInvert", 240, constInt}, {"ALPHA_BLACK_WHITE_POINT", 244, constInt},
		{"alphaTextureBlackPoint", 248, constFloat}, {"alphaTextureWhitePoint", 252, constFloat},
		{"alphaTextureMidPoint", 256, constFloat},
		{"paletteTexture_texture_textureIndex", 260, constInt}, {"paletteTexture_texture_frameCount", 268, constInt},
		{"fresnelIntensity", 272, constFloat}, {"fresnelPower", 276, constFloat},
		{"opacityMin", 280, constFloat}, {"fresnelInvert", 284, constInt},
		{"overrideMetallic", 288, constFloat}, {"overrideRoughness", 292, constFloat}, {"nonMetalIor", 296, constFloat},
		{"specularIntensity", 300, constFloat},
		{"reflection_map_texture_textureIndex", 304, constInt},
		{"taaMaskConstants", 320, constVector},
		{"DepthFadeRange", 336, constFloat}, {"DepthFadeInvert", 340, constInt}, {"DepthFadeExponent", 344, constFloat},
	}
	// litMeshNormalTranslucentReflectConstants: 2e926792 (base, uvDistortionMap, normalMap,
	// reflection_map; no alpha, no palette). Map-local (any/levels/multi/sgh_blueprint); same
	// confirmation basis as litMeshPaletteReflectConstants above.
	litMeshNormalTranslucentReflectConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"basemapSlideU", 36, constFloat}, {"basemapSlideV", 40, constFloat}, {"basemapScaleU", 44, constFloat},
		{"basemapScaleV", 48, constFloat}, {"basemapScaleRateU", 52, constFloat}, {"basemapScaleRateV", 56, constFloat},
		{"basemapRotationRate", 60, constFloat}, {"basemapRandomOffset", 64, constInt},
		{"uvDistortionMapSlideU", 68, constFloat}, {"uvDistortionMapSlideV", 72, constFloat},
		{"uvDistortionRandomOffset", 76, constInt}, {"baseMapUseScrollingUV", 80, constInt},
		{"distortionMapIsZeroCentered", 84, constInt}, {"singleChannelColor", 88, constInt},
		{"baseTexture_texture_textureIndex", 92, constInt}, {"baseTexture_texture_frameCount", 100, constInt},
		{"baseTexture_texture_transform", 112, constVector},
		{"baseMapUVDistortionStrength", 128, constFloat}, {"uvDistortionMap_texture_textureIndex", 132, constInt},
		{"uvDistortionMap_texture_frameCount", 140, constInt}, {"uvDistortionMap_texture_transform", 144, constVector},
		{"baseTextureInvert", 160, constInt}, {"baseTextureDesaturation", 164, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 168, constInt}, {"baseTextureBlackPoint", 172, constFloat},
		{"baseTextureWhitePoint", 176, constFloat}, {"baseTextureMidPoint", 180, constFloat},
		{"applyBWPToBaseAlpha", 184, constInt}, {"SYNC_TEXTURE_ANIM", 188, constInt},
		{"normalMapUseScrollingUV", 192, constInt}, {"normalMap_texture_textureIndex", 196, constInt},
		{"normalMap_texture_frameCount", 204, constInt}, {"normalMap_texture_transform", 208, constVector},
		{"normalMapUVDistortionStrength", 224, constFloat}, {"flipNormalMapY", 228, constInt},
		{"normalMapFrameIndex", 232, constFloat}, {"normalMapAnimationRate", 236, constFloat},
		{"normalMapStrength", 240, constFloat},
		{"overrideMetallic", 244, constFloat}, {"overrideRoughness", 248, constFloat}, {"nonMetalIor", 252, constFloat},
		{"specularIntensity", 256, constFloat}, {"translucenceAffectsAlpha", 260, constInt},
		{"translucenceMaskValue", 264, constFloat}, {"translucenceIntensity", 268, constFloat},
		{"translucenceMin", 272, constFloat}, {"translucenceAngleFadeInBegin", 276, constFloat},
		{"translucenceAngleFadeInEnd", 280, constFloat}, {"invertTranslucenceMask", 284, constInt},
		{"translucenceWrapAroundValue", 288, constFloat}, {"translucenceBackLitScalar", 292, constFloat},
		{"reflection_map_texture_textureIndex", 296, constInt},
		{"taaMaskConstants", 304, constVector},
		{"DepthFadeRange", 320, constFloat}, {"DepthFadeInvert", 324, constInt}, {"DepthFadeExponent", 328, constFloat},
	}
)

// Radial particle shaders (0a653423, db8d2e4f, 40ec913b, f2937612, 5c9dee59, 8a02d824, 95297e5c,
// 455c929b, 53c6b84a, 7cb69411, 75d9ae29): polar/ripple texture shaders with no lighting, drawn on
// ProgramRadial (a new program added in effects.js). The textures are read at the base UV through
// their own transforms; the ripple noise texture modulates the final alpha by its own red channel.
// The mask textures (where present) multiply the alpha. No palette, no flow, no heat, no lighting.
//
// 0a653423: tex01, tex02, ripplenoise (three textures, no mask).
// db8d2e4f: tex01, ripplenoise (two textures, no mask).
// 40ec913b: tex01, ripplenoise, mask_tex (three textures, with mask).
// f2937612: tex01, ripplenoise, mask_tex (three textures, with mask; same shape as 40ec913b).
// 5c9dee59: tex01, ripplenoise, mask_tex (same shape).
// 8a02d824: tex01, ripplenoise, mask_tex, mask2_tex (four textures, two masks).
// 95297e5c: tex01, tex02, uvd_tex, ripplenoise, mask_tex, mask2_tex (six textures, with UV
// distortion and two masks).
// 455c929b: Tex_01, Texture_02, Tex_Alpha, Tex_UVDist, Tex_Palette (five textures, named
// differently; Tex_Palette is a real palette, Tex_UVDist is a UV distortion map).
// 75d9ae29: ripplenoise only (one texture, no base texture; the ripple noise is the whole color).
// 53c6b84a (wiretex, convert_uvd_tex, convert_uvd_tex2, ripplenoise) and 7cb69411 (tex01, tex02,
// ripplenoise, convert_uvd_tex, convert_uvd_tex2) are NOT laid out: their pixel programs distort
// the base UV with their two convert_uvd_tex maps, and the shader's own declared parameters carry
// no UV-distortion strength or transform to read (checked against the parameters the shader
// declares, TestParticleShaderLayouts), so the distortion is not implemented and they are left
// out (docs/SOLVED.md "Pixel program tracer").
var (
	radialThreeConstants = []shaderConstant{ // 0a653423: tex01, tex02, ripplenoise
		{"ConstantScreenSize", 0, constInt}, {"premultiplied_alpha_scale", 8, constFloat},
		{"do_unpremultiply_alpha", 12, constInt}, {"DepthFadeAsVCoord", 16, constInt},
		{"writeLightingIntensity", 20, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"tex01_texture_textureIndex", 36, constInt}, {"tex01_texture_frameCount", 44, constInt},
		{"tex02_texture_textureIndex", 64, constInt}, {"tex02_texture_frameCount", 72, constInt},
		{"ripplenoise_texture_textureIndex", 160, constInt}, {"ripplenoise_texture_frameCount", 168, constInt},
		{"DepthFadeRange", 320, constFloat}, {"DepthFadeInvert", 324, constInt}, {"DepthFadeExponent", 328, constFloat},
	}
	radialTwoConstants = []shaderConstant{ // db8d2e4f: tex01, ripplenoise
		{"ConstantScreenSize", 0, constInt}, {"premultiplied_alpha_scale", 8, constFloat},
		{"do_unpremultiply_alpha", 12, constInt}, {"DepthFadeAsVCoord", 16, constInt},
		{"writeLightingIntensity", 20, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"tex01_texture_textureIndex", 36, constInt}, {"tex01_texture_frameCount", 44, constInt},
		{"ripplenoise_texture_textureIndex", 108, constInt}, {"ripplenoise_texture_frameCount", 116, constInt},
		{"DepthFadeRange", 256, constFloat}, {"DepthFadeInvert", 260, constInt}, {"DepthFadeExponent", 264, constFloat},
	}
	radialMaskConstants = []shaderConstant{ // 40ec913b, 5c9dee59: tex01, ripplenoise, mask_tex
		{"ConstantScreenSize", 0, constInt}, {"premultiplied_alpha_scale", 8, constFloat},
		{"do_unpremultiply_alpha", 12, constInt}, {"DepthFadeAsVCoord", 16, constInt},
		{"writeLightingIntensity", 20, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"tex01_texture_textureIndex", 36, constInt}, {"tex01_texture_frameCount", 44, constInt},
		{"ripplenoise_texture_textureIndex", 112, constInt}, {"ripplenoise_texture_frameCount", 120, constInt},
		{"mask_tex_texture_textureIndex", 232, constInt}, {"mask_tex_texture_frameCount", 240, constInt},
		{"DepthFadeRange", 304, constFloat}, {"DepthFadeInvert", 308, constInt}, {"DepthFadeExponent", 312, constFloat},
	}
	// radialMaskOffsetConstants: f2937612, same shape as radialMaskConstants but ripplenoise at
	// byte 108 (not 112).
	radialMaskOffsetConstants = []shaderConstant{ // f2937612: tex01, ripplenoise, mask_tex
		{"ConstantScreenSize", 0, constInt}, {"premultiplied_alpha_scale", 8, constFloat},
		{"do_unpremultiply_alpha", 12, constInt}, {"DepthFadeAsVCoord", 16, constInt},
		{"writeLightingIntensity", 20, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"tex01_texture_textureIndex", 36, constInt}, {"tex01_texture_frameCount", 44, constInt},
		{"ripplenoise_texture_textureIndex", 108, constInt}, {"ripplenoise_texture_frameCount", 116, constInt},
		{"mask_tex_texture_textureIndex", 232, constInt}, {"mask_tex_texture_frameCount", 240, constInt},
		{"DepthFadeRange", 304, constFloat}, {"DepthFadeInvert", 308, constInt}, {"DepthFadeExponent", 312, constFloat},
	}
	radialTwoMaskConstants = []shaderConstant{ // 8a02d824: tex01, ripplenoise, mask_tex, mask2_tex
		{"ConstantScreenSize", 0, constInt}, {"premultiplied_alpha_scale", 8, constFloat},
		{"do_unpremultiply_alpha", 12, constInt}, {"DepthFadeAsVCoord", 16, constInt},
		{"writeLightingIntensity", 20, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"tex01_texture_textureIndex", 36, constInt}, {"tex01_texture_frameCount", 44, constInt},
		{"ripplenoise_texture_textureIndex", 108, constInt}, {"ripplenoise_texture_frameCount", 116, constInt},
		{"mask_tex_texture_textureIndex", 232, constInt}, {"mask_tex_texture_frameCount", 240, constInt},
		{"mask2_tex_texture_textureIndex", 280, constInt}, {"mask2_tex_texture_frameCount", 288, constInt},
		{"DepthFadeRange", 352, constFloat}, {"DepthFadeInvert", 356, constInt}, {"DepthFadeExponent", 360, constFloat},
	}
	radialFullConstants = []shaderConstant{ // 95297e5c: tex01, tex02, uvd_tex, ripplenoise, mask_tex, mask2_tex
		{"ConstantScreenSize", 0, constInt}, {"premultiplied_alpha_scale", 8, constFloat},
		{"do_unpremultiply_alpha", 12, constInt}, {"DepthFadeAsVCoord", 16, constInt},
		{"writeLightingIntensity", 20, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"tex01_texture_textureIndex", 36, constInt}, {"tex01_texture_frameCount", 44, constInt},
		{"tex02_texture_textureIndex", 64, constInt}, {"tex02_texture_frameCount", 72, constInt},
		{"uvd_tex_texture_textureIndex", 96, constInt}, {"uvd_tex_texture_frameCount", 104, constInt},
		{"ripplenoise_texture_textureIndex", 188, constInt}, {"ripplenoise_texture_frameCount", 196, constInt},
		{"mask_tex_texture_textureIndex", 336, constInt}, {"mask_tex_texture_frameCount", 344, constInt},
		{"mask2_tex_texture_textureIndex", 376, constInt}, {"mask2_tex_texture_frameCount", 384, constInt},
		{"DepthFadeRange", 448, constFloat}, {"DepthFadeInvert", 452, constInt}, {"DepthFadeExponent", 456, constFloat},
	}
	radialNamedConstants = []shaderConstant{ // 455c929b: Tex_01, Texture_02, Tex_Alpha, Tex_UVDist, Tex_Palette
		{"ConstantScreenSize", 0, constInt}, {"premultiplied_alpha_scale", 8, constFloat},
		{"do_unpremultiply_alpha", 12, constInt}, {"DepthFadeAsVCoord", 16, constInt},
		{"writeLightingIntensity", 20, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"Tex_01_texture_textureIndex", 36, constInt}, {"Tex_01_texture_frameCount", 44, constInt},
		{"Texture_02_texture_textureIndex", 64, constInt}, {"Texture_02_texture_frameCount", 72, constInt},
		{"Tex_Alpha_texture_textureIndex", 96, constInt}, {"Tex_Alpha_texture_frameCount", 104, constInt},
		{"Tex_UVDist_texture_textureIndex", 236, constInt}, {"Tex_UVDist_texture_frameCount", 244, constInt},
		{"Tex_Palette_texture_textureIndex", 180, constInt}, {"Tex_Palette_texture_frameCount", 188, constInt},
		// The recipe's per-texture Mult/Pow and the palette's offset and use (traced per/455c929b.txt).
		{"Tex_01_Mult", 128, constFloat}, {"Tex_01_Pow", 132, constFloat},
		{"Tex_02_Mult", 136, constFloat}, {"Tex_02_Pow", 140, constFloat},
		{"Tex_Alpha_Mult", 144, constFloat}, {"Tex_Alpha_Pow", 148, constFloat},
		{"Palette_Offset_Mult", 152, constFloat}, {"Palette_Offset_Pow", 156, constFloat},
		{"Use_Palette", 160, constFloat},
		{"DepthFadeRange", 304, constFloat}, {"DepthFadeInvert", 308, constInt}, {"DepthFadeExponent", 312, constFloat},
	}
	radialRippleOnlyConstants = []shaderConstant{ // 75d9ae29: ripplenoise only
		{"ConstantScreenSize", 0, constInt}, {"premultiplied_alpha_scale", 8, constFloat},
		{"do_unpremultiply_alpha", 12, constInt}, {"DepthFadeAsVCoord", 16, constInt},
		{"writeLightingIntensity", 20, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"ripplenoise_texture_textureIndex", 56, constInt}, {"ripplenoise_texture_frameCount", 64, constInt},
		{"DepthFadeRange", 208, constFloat}, {"DepthFadeInvert", 212, constInt}, {"DepthFadeExponent", 216, constFloat},
	}
	// radialTex3Constants: 84b96a4d (Tex_01, Texture_02, Tex_Alpha, Tex_03; ported from
	// infinite-library particle_look.go, commit 76b778d, CONFIRMED by DXC dump 84b96a4d forward pixel
	// program a8afaf4e_pixel.txt lines 73-114 and Game.ShaderParameters; the four
	// *_texture_transform float4s are undeclared in ShaderParameters like 455c929b's, confirmed at
	// bytes 48/80/112/192 in $Globals and populated live in prt3 e66f1245). Used by the Shroud
	// Screen deploy/despawn hex-panel mesh shell (prt3 e66f1245, pmdf fbf57d6a, effe 6e724bd2/
	// c0a53a9f). Forward PS a8afaf4e has NO Fresnel term (NORMAL1 unused): it sums sat(Mult*pow(R,Pow))
	// across Tex_01 (UV0), Texture_02 (screen-space UV with CamDist_Min/Max -> V_mult_01/02 V-scale),
	// and Tex_03 (UV0, bitm 86d90332 .r), multiplies by COLOR0.rgb, and takes alpha from
	// sat(Tex_Alpha_Mult * pow(Tex_Alpha.a, Tex_Alpha_Pow)) * COLOR0.a (bitm 86d90332 .a). A post-
	// Tex_Alpha black/white-point remap of that alpha (infinite-library 4bddb93, forward PS a8afaf4e
	// lines 934-962) runs client-side in the view's radial draw path, not here (particle_look.go
	// only lays out the shader's own constants).
	radialTex3Constants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"premultiplied_alpha_scale", 8, constFloat},
		{"do_unpremultiply_alpha", 12, constInt}, {"DepthFadeAsVCoord", 16, constInt},
		{"writeLightingIntensity", 20, constInt}, {"useExposureOverride", 24, constInt},
		{"exposureAmount", 28, constFloat}, {"texcoordRotation", 32, constInt},
		{"Tex_01_texture_textureIndex", 36, constInt}, {"Tex_01_texture_frameCount", 44, constInt},
		{"Tex_01_texture_transform", 48, constVector},
		{"Texture_02_texture_textureIndex", 64, constInt}, {"Texture_02_texture_frameCount", 72, constInt},
		{"Texture_02_texture_transform", 80, constVector},
		{"Tex_Alpha_texture_textureIndex", 96, constInt}, {"Tex_Alpha_texture_frameCount", 104, constInt},
		{"Tex_Alpha_texture_transform", 112, constVector},
		{"Tex_01_Pow", 128, constFloat}, {"Tex_01_Mult", 132, constFloat},
		{"Tex_02_Pow", 136, constFloat}, {"Tex_02_Mult", 140, constFloat},
		{"Tex_Alpha_Pow", 144, constFloat}, {"Tex_Alpha_Mult", 148, constFloat},
		{"CamDist_Min", 152, constFloat}, {"CamDist_Max", 156, constFloat},
		{"V_mult_01", 160, constFloat}, {"V_mult_02", 164, constFloat},
		{"Tex_03_texture_textureIndex", 168, constInt}, {"Tex_03_texture_frameCount", 176, constInt},
		{"Tex_03_texture_transform", 192, constVector},
		{"Tex_03_Pow", 208, constFloat}, {"Tex_03_Mult", 212, constFloat},
		{"DepthFadeRange", 240, constFloat}, {"DepthFadeInvert", 244, constInt}, {"DepthFadeExponent", 248, constFloat},
	}
	// fresnelGradientSpriteConstants: 83b64e1a (baseTexture, alphaMap, fresnelGradientTexture; ported
	// from infinite-library particle_look.go, commit 76b778d, CONFIRMED by DXC dump 83b64e1a forward
	// pixel program dc597371_pixel.txt lines 73-124 and Game.ShaderParameters; the two
	// *_texture_transform float4s are undeclared in ShaderParameters, confirmed at bytes 64/128 in
	// $Globals). Sprite core (baseTexture + alphaMap + singleChannelColor) with a Fresnel gradient
	// texture sampled at u=sat(|N x V|) multiplying alpha alongside pow(fresnelInvert ? 1-|N.V| :
	// |N.V|, fresnelPower) * fresnelIntensity * (1-opacityMin) + opacityMin. Laid out under
	// ProgramSprite (fresnelGradientTexture bound and slot-checked; its Fresnel gradient multiply is
	// not yet drawn by onyx's particle draw path, the same named approximation the Library leaves
	// it at). The second, bubble-sized Shroud deploy mesh (prt3 3bb22cca/2a6c0504) binds this shader.
	fresnelGradientSpriteConstants = []shaderConstant{
		{"ConstantScreenSize", 0, constInt}, {"SphereWarpStrength", 4, constFloat},
		{"premultiplied_alpha_scale", 8, constFloat}, {"do_unpremultiply_alpha", 12, constInt},
		{"DepthFadeAsVCoord", 16, constInt}, {"writeLightingIntensity", 20, constInt},
		{"useExposureOverride", 24, constInt}, {"exposureAmount", 28, constFloat},
		{"texcoordRotation", 32, constInt}, {"singleChannelColor", 36, constInt},
		{"baseTexture_texture_textureIndex", 40, constInt}, {"baseTexture_texture_frameCount", 48, constInt},
		{"baseTexture_texture_transform", 64, constVector},
		{"baseTextureInvert", 80, constInt}, {"baseTextureDesaturation", 84, constFloat},
		{"ALBEDO_BLACK_WHITE_POINT", 88, constInt}, {"baseTextureBlackPoint", 92, constFloat},
		{"baseTextureWhitePoint", 96, constFloat}, {"baseTextureMidPoint", 100, constFloat},
		{"SYNC_TEXTURE_ANIM", 108, constInt},
		{"alphaMap_texture_textureIndex", 112, constInt}, {"alphaMap_texture_frameCount", 120, constInt},
		{"alphaMap_texture_transform", 128, constVector},
		{"alphaMapFrameIndex", 144, constFloat}, {"alphaMapAnimationRate", 148, constFloat},
		{"useAlphaMapRed", 152, constInt}, {"alphaTextureInvert", 156, constInt},
		{"ALPHA_BLACK_WHITE_POINT", 160, constInt}, {"alphaTextureBlackPoint", 164, constFloat},
		{"alphaTextureWhitePoint", 168, constFloat}, {"alphaTextureMidPoint", 172, constFloat},
		{"fresnelIntensity", 176, constFloat}, {"fresnelPower", 180, constFloat},
		{"opacityMin", 184, constFloat}, {"fresnelInvert", 188, constInt},
		{"fresnelGradientTexture_texture_textureIndex", 192, constInt},
		{"fresnelGradientTexture_texture_frameCount", 200, constInt},
		{"FRESNEL_BLACK_WHITE_POINT", 208, constInt}, {"fresnelTextureBlackPoint", 212, constFloat},
		{"fresnelTextureWhitePoint", 216, constFloat}, {"fresnelTextureMidPoint", 220, constFloat},
		{"DepthFadeRange", 240, constFloat}, {"DepthFadeInvert", 244, constInt}, {"DepthFadeExponent", 248, constFloat},
	}
)

// The five procedural shaders (09c81cf9, 5aa29b78, 88b4c315, c7b1dd68, 3250eafc) are NOT laid
// out: their color is computed from the UV and frame alone by their pixel programs (node-graph
// shaders, no textures beyond 3250eafc's background), and the project rule is that effects come
// from game data, never invented math (docs/SOLVED.md "Pixel program tracer"). Tracing each of
// the five programs was considered and dropped: their recipes are sums of sines with per-shader
// constants folded into the bytecode (the K(...) tool-collapsed constants), no declared parameter
// stands behind the wave/grid frequency, so a faithful port would need to read each program's own
// bytecode for its constants. They are left out (the census counts them), what they need is
// named in docs/SOLVED.md.
//
// particleShaders are the particle shaders laid out, by `shdv` GlobalID (see the header); the
// textures are in the order of the postprocess texture records.
var particleShaders = map[uint32]shaderLayout{
	0x9b1c511e: {program: ProgramSprite, textures: []string{"baseTexture", "alphaMap", "paletteTexture"}, constants: spriteConstants},
	0x0461c4a7: {program: ProgramFlow, textures: []string{"baseTexture", "paletteTexture", "oflowmap"}, constants: flowConstants},
	0x96db07b6: {program: ProgramMesh, textures: []string{"baseTexture", "uvDistortionMap", "alphaMap", "paletteTexture"}, constants: meshConstants},
	// Heat overlay (above).
	0x881b405d: {program: ProgramHeat, textures: []string{"baseTexture", "alphaMap", "paletteTexture", "heatMap", "heatPaletteTexture"}, constants: heatSpriteConstants},
	0xd6b89d52: {program: ProgramHeat, textures: []string{"baseTexture", "alphaMap", "paletteTexture", "oflowmap", "heatMap", "heatPaletteTexture"}, constants: heatFlowConstants},
	0x16d89a79: {program: ProgramHeat, textures: []string{"baseTexture", "paletteTexture", "heatMap", "heatPaletteTexture"}, constants: heatSpriteNoAlphaConstants},
	// Flow-shaped with custom names, drawn on its own program (above).
	0xeba5df59: {program: ProgramSelfPalette, textures: []string{"baseTexture", "paletteTexture", "oflowmap"}, constants: flowCustomNamesConstants},
	// Plasma, drawn as sprite by role (above); plasmaNoiseTextureB is bound (so the slot count
	// matches the tag) and sampled client-side for the palette index's |A - B| (above).
	0x7094f70e: {program: ProgramSprite, textures: []string{"alphaMap", "paletteTexture", "baseTexture", "plasmaNoiseTextureB"}, constants: plasmaConstants},
	// Distortion (above).
	0x7e36462d: {program: ProgramDistortion, textures: []string{"baseTexture", "alphaMap"}, constants: distortionConstants},
	0x06f7d457: {program: ProgramDistortion, textures: []string{"baseTexture"}, constants: distortionBaseOnlyConstants},
	// Reflection (above): only 5c07b9ce keeps ProgramReflect; the other four are laid out on their
	// own base program, reflection_map bound but unread.
	0x82b765f9: {program: ProgramSprite, textures: []string{"baseTexture", "alphaMap", "paletteTexture", "oflowmap", "reflection_map"}, constants: reflectFlowAlphaConstants},
	0x75c777c7: {program: ProgramFlow, textures: []string{"baseTexture", "paletteTexture", "oflowmap", "reflection_map"}, constants: reflectFlowConstants},
	0x5c07b9ce: {program: ProgramReflect, textures: []string{"baseTexture", "paletteTexture", "normalMap", "reflection_map"}, constants: reflectNormalConstants},
	0xb265be7d: {program: ProgramSprite, textures: []string{"baseTexture", "alphaMap", "paletteTexture", "oflowmap", "reflection_map"}, constants: reflectFlowAlphaTranslucenceConstants},
	0x43cef82a: {program: ProgramSprite, textures: []string{"baseTexture", "oflowmap", "normalMap", "reflection_map"}, constants: reflectFlowNormalConstants},
	// Lit particles read whole by the pixel program tracer (above).
	0xcd761c37: {program: ProgramLit, textures: []string{"baseTexture", "alphaMap", "paletteTexture", "heatMap", "heatPaletteTexture", "reflection_map"}, constants: litSpriteConstants},
	0x3bdf674a: {program: ProgramLit, textures: []string{"baseTexture", "normalMap", "reflection_map"}, constants: litNormalConstants},
	0x0aa8d668: {program: ProgramLit, textures: []string{"baseTexture", "alphaMap", "oflowmap", "reflection_map"}, constants: litFlowAlphaConstants},
	0x3b1b7faf: {program: ProgramLit, textures: []string{"baseTexture", "uvDistortionMap", "paletteTexture", "normalMap", "reflection_map"}, constants: litPaletteNormalDistortionConstants},
	0x4c6ff8c5: {program: ProgramLit, textures: []string{"baseTexture", "oflowmap", "heatMap", "heatPaletteTexture", "reflection_map"}, constants: litFlowHeatConstants},
	0xece67da0: {program: ProgramLit, textures: []string{"baseTexture", "oflowmap", "normalMap", "heatMap", "heatPaletteTexture", "reflection_map"}, constants: litFlowNormalHeatConstants},
	0x25691f15: {program: ProgramLit, textures: []string{"baseTexture", "normalMap", "reflection_map"}, constants: litNormalOnlyConstants},
	// Recharge lit family (LOCAL-CHANGE, ported from infinite-library, see the comment above).
	0x552a3653: {program: ProgramLit, textures: []string{"baseTexture", "alphaMap", "heatMap", "heatPaletteTexture"}, constants: litSpriteHeatConstants},
	0x32b3bcfd: {program: ProgramLit, textures: []string{"baseTexture", "alphaMap", "flowMap", "heatMap", "heatPaletteTexture"}, constants: litSpriteFlowHeatConstants},
	0x1d7dea76: {program: ProgramLit, textures: []string{"baseTexture", "uvDistortionMap", "alphaMap", "reflection_map"}, constants: litMeshAlphaTranslucentReflectConstants},
	0x9d637765: {program: ProgramLit, textures: []string{"baseTexture", "uvDistortionMap", "alphaMap", "normalMap", "reflection_map"}, constants: litMeshAlphaNormalReflectConstants},
	0x473c296e: {program: ProgramLit, textures: []string{"baseTexture", "uvDistortionMap", "alphaMap", "paletteTexture", "reflection_map"}, constants: litMeshPaletteReflectConstants},
	0x2e926792: {program: ProgramLit, textures: []string{"baseTexture", "uvDistortionMap", "normalMap", "reflection_map"}, constants: litMeshNormalTranslucentReflectConstants},
	// Radial/ripple shaders (above): no lighting, polar textures with a ripple-noise alpha modulate.
	// 53c6b84a and 7cb69411 are left out (their UV-distortion maps are not implemented, the radial
	// header above).
	0x0a653423: {program: ProgramRadial, textures: []string{"tex01", "tex02", "ripplenoise"}, constants: radialThreeConstants},
	0xdb8d2e4f: {program: ProgramRadial, textures: []string{"tex01", "ripplenoise"}, constants: radialTwoConstants},
	0x40ec913b: {program: ProgramRadial, textures: []string{"tex01", "ripplenoise", "mask_tex"}, constants: radialMaskConstants},
	0xf2937612: {program: ProgramRadial, textures: []string{"tex01", "ripplenoise", "mask_tex"}, constants: radialMaskOffsetConstants},
	0x5c9dee59: {program: ProgramRadial, textures: []string{"tex01", "ripplenoise", "mask_tex"}, constants: radialMaskConstants},
	0x8a02d824: {program: ProgramRadial, textures: []string{"tex01", "ripplenoise", "mask_tex", "mask2_tex"}, constants: radialTwoMaskConstants},
	0x95297e5c: {program: ProgramRadial, textures: []string{"tex01", "tex02", "uvd_tex", "ripplenoise", "mask_tex", "mask2_tex"}, constants: radialFullConstants},
	0x455c929b: {program: ProgramRadial, textures: []string{"Tex_01", "Texture_02", "Tex_Alpha", "Tex_Palette", "Tex_UVDist"}, constants: radialNamedConstants},
	0x75d9ae29: {program: ProgramRadial, textures: []string{"ripplenoise"}, constants: radialRippleOnlyConstants},
	// Shroud Screen deploy shell (84b96a4d, ported from infinite-library 76b778d) and its
	// Fresnel-gradient bubble-sized companion mesh (83b64e1a, same commit).
	0x84b96a4d: {program: ProgramRadial, textures: []string{"Tex_01", "Texture_02", "Tex_Alpha", "Tex_03"}, constants: radialTex3Constants},
	0x83b64e1a: {program: ProgramSprite, textures: []string{"baseTexture", "alphaMap", "fresnelGradientTexture"}, constants: fresnelGradientSpriteConstants},
	// Node-graph shaders read whole by the pixel program tracer (above).
	0x688fd991: {program: ProgramMask, textures: []string{"baseTexture"}, constants: maskConstants},
	0xf0e27dfa: {program: ProgramGradient, textures: []string{}, constants: gradientConstants},
	// Tint, read from its own forward pixel program (above).
	0x2aed88e9: {program: ProgramTint, textures: []string{"Tex_01"}, constants: tintConstants},
}

// ParticleShaderConstants returns, for a laid-out shader, its constants' names and bytes (for the
// census's check against the shader's declared parameters); false for another shader.
func ParticleShaderConstants(shader uint32) (map[string]int, bool) {
	l, ok := particleShaders[shader]
	if !ok {
		return nil, false
	}
	out := map[string]int{}
	for _, c := range l.constants {
		out[c.name] = c.at
	}
	return out, true
}

// ParticleTexture is a texture bound to a particle's shader: its name and bitmap.
type ParticleTexture struct {
	Name   string
	Bitmap uint32
}

// ParticleLook is what a particle draws.
type ParticleLook struct {
	ID         uint32
	Shader     uint32
	Program    ParticleProgram
	Appearance uint32
	// CenterOffset: the quad/mesh's own drawn center, offset from the particle's position in its own
	// local billboard plane (x, y; prt3OffCenterOffset above), {0, 0} on 86.8% of real tags.
	CenterOffset [2]float32
	// SpriteRect: the first "runtime m_sprite" record's gpu_sprite_array (prt3OffSprites above), the
	// sprite quad's corners as offset (x, y) and scale (z, w): a corner is xy + zw * (0 or 1) times
	// the particle's size. (-1, -1, 2, 2) is the square quad (equipment icon 47051084); the equipment
	// pad line dd5be119 carries (-0.125, -1, 0.25, 2). Zero when the tag has no sprite record.
	SpriteRect [4]float32
	// Blend is the postprocess record's alpha blend mode, RootBlend the root's (see the header).
	Blend     int
	RootBlend int
	Textures  []ParticleTexture
	// Constants: the shader's named constants (one value, four for a float4).
	Constants map[string][]float64
	// Model: the particle's mesh (`pmdf`), 0 for a sprite.
	Model uint32
	// Derived: its shader's layout was read from the parameters it declares (see the header).
	Derived bool
}

// tracedCores are particle shaders whose forward pixel program the pixel program tracer
// (mapextractor/internal/himap dxil_trace_test.go, docs/SOLVED.md "Pixel program tracer") found to
// hold the material core of the sprite program: the same reads of baseTexture, alphaMap and
// paletteTexture (or a subset), combined the same way into color and alpha. Each is laid out from
// the parameters it declares as a derived shader is; the names listed are the textures its tag also
// binds that the core does not read: oflowmap (its reads only move the base's and alpha map's
// coordinates, the flow warp and frame blend no program draws) and reflection_map (declared and
// bound by the lit shaders, never read by their forward pass). Left out, so not drawn: the lit
// shaders' lighting (30d64033, a6db25f2, b8c2d808, 23bb4db3: light clusters, sun, probes, shadows),
// the flow blend (c8fefad4, 9c8f6a88, 2a412a45, b8c2d808, 23bb4db3), 9c8f6a88's fresnel opacity.
var tracedCores = map[uint32][]string{
	0xc8fefad4: {"oflowmap"},                   // base, alpha, palette: 9b1c511e's core
	0x9c8f6a88: {"oflowmap"},                   // base, alpha, palette: 9b1c511e's core
	0x30d64033: {"reflection_map"},             // base, alpha, palette: 9b1c511e's core, lit
	0x2a412a45: {"oflowmap"},                   // base, alpha: e49f1516's core
	0xa6db25f2: {"reflection_map"},             // base, alpha: e49f1516's core, lit
	0xb8c2d808: {"oflowmap", "reflection_map"}, // base, alpha: e49f1516's core, lit
	0x23bb4db3: {"oflowmap", "reflection_map"}, // base only: e478aa64's core, lit
}

// LOCAL-CHANGE (infinite-theater-3d fix/pp-shot): fresnelCores are derived sprite-core shaders whose
// forward pixel program also multiplies the opacity by the mesh program's fresnel term. c7e13323
// (the Plasma Pistol's charged shot cone, prt3 9aa55d51 on pmdf 577febc5; turret_plasma's shader),
// pixel shbc 8df1ab91 lines 1002-1020: f = saturate(|dot(N, V)|), 1 - f when fresnelInvert (reg 14.z),
// alpha *= opacityMin + (1 - opacityMin) x fresnelIntensity x f^fresnelPower (reg 13.w, 14.x, 14.y),
// the same term as 96db07b6's MESH_FRESNEL. derivedLayout takes only the sprite program's constants,
// so these four are added from the shader's own declared bytes. 9c8f6a88 (tracedCores) also has a
// fresnel opacity, not traced here, so not listed.
//
// LOCAL-CHANGE (infinite-theater-3d fix/oddball-fp-flame-fade): 9c8f6a88 (the Oddball skull shell
// ef15af85) added: its pixel 189b6342 L1140-1163 multiplies the alpha by fresnelIntensity x
// |N.V|^fresnelPower, inverted by fresnelInvert, with opacityMin 0 on the skull (infinite-library
// decode/oddball-materials 486e318b, docs/research/oddball-materials.md section 1.2, CONFIRMED).
//
// LOCAL-CHANGE (infinite-theater-3d land/shield-ring): c047d2b0 (the shield break's ring, prt3
// a5580db0 on pmdf a16ed9b7, a sphere of radius 0.3) added: its forward pixel program d2a3172b
// L936-L951 takes f = saturate(|dot(normalize(P - pvCameraPosition), NORMAL1)|), 1 - f when
// fresnelInvert (reg 7.z), and multiplies the alpha by opacityMin + (1 - opacityMin) x
// fresnelIntensity x f^fresnelPower (reg 6.w, 7.x, 7.y); NORMAL1 is the mesh normal on the
// billboard basis (vertex 8b9fc04d %692-%698). a5580db0 sets 2, 1.25, 0, 0.
var fresnelCores = map[uint32]bool{0xc7e13323: true, 0x9c8f6a88: true, 0xc047d2b0: true}

var fresnelConstantNames = []string{"fresnelIntensity", "fresnelPower", "opacityMin", "fresnelInvert"}

// LOCAL-CHANGE (infinite-theater-3d fix/oddball-fp-flame-fade): flowCores are derived sprite-core
// shaders whose forward pixel program warps the flipbook by its flow map and blends each frame into
// the next (infinite-library decode/oddball-materials 486e318b, docs/research/oddball-materials.md
// section 2, CONFIRMED): c8fefad4 pixel 98683624 L684-975 (the flames 029c944c, b6946b1f) and
// 9c8f6a88 pixel 189b6342 (the skull shell ef15af85, the same code). The frame and its fraction
// come from oflowmap_texture_frameCount; flowStrength scales the signed flow; oflowLooped wraps the
// last frame's next frame to 0; flowAffectsAlpha samples the alpha map at the same warped UVs and
// blends it the same way. derivedLayout takes only the sprite program's constants, so these are
// added from the shader's own declared bytes.
var flowCores = map[uint32]bool{0xc8fefad4: true, 0x9c8f6a88: true}

var flowCoreConstants = []shaderConstant{
	{"oflowmap_texture_frameCount", 0, constInt}, {"flowStrength", 0, constFloat},
	{"oflowLooped", 0, constInt}, {"flowAffectsAlpha", 0, constInt},
}

// derivedLayout lays out a shader from the parameters it declares (StringID -> byte) and its texture
// records `tex` (n of them): see the header. `unread` are textures the shader binds that its program
// does not read (tracedCores): named and slot-checked like the others, left out of the subset test.
//
// derivedExtraFlags are named scalar constants outside the matched program's own list that a
// derived shader may also declare: not a texture, so derivedLayout's base-constants loop (below)
// never finds it on its own. singleChannelColor (docs/SOLVED.md "Pixel program tracer", core C5:
// e478aa64 and the three other sprite shaders sharing its core) takes color from the base sample's
// R and alpha from its G, instead of the usual R/G/B/A; read here so every derived sprite shader
// that declares it gets it, not just e478aa64.
var derivedExtraFlags = []string{"singleChannelColor"}

func derivedLayout(declared map[uint32]int, tex []byte, n int, unread []string) (shaderLayout, error) {
	candidates := append([]string{"baseTexture", "alphaMap", "paletteTexture", "uvDistortionMap", "oflowmap"}, unread...)
	names := make([]string, n)
	for k := range names {
		slot := int(u16(tex, k*prt3TextureSize+prt3TextureOffSlot))
		for _, c := range candidates {
			if b, ok := declared[ShaderConstantHash(c+"_texture_textureIndex")]; ok && b == slot {
				names[k] = c
			}
		}
		if names[k] == "" {
			return shaderLayout{}, fmt.Errorf("texture %d at slot %d names no texture a program reads", k, slot)
		}
	}
	skip := map[string]bool{}
	for _, u := range unread {
		skip[u] = true
	}
	var core []string
	for _, nm := range names {
		if !skip[nm] {
			core = append(core, nm)
		}
	}
	for _, id := range []uint32{0x9b1c511e, 0x0461c4a7, 0x96db07b6} {
		base := particleShaders[id]
		if !subsetOfNames(core, base.textures) {
			continue
		}
		out := shaderLayout{program: base.program, textures: names}
		for _, c := range base.constants {
			if b, ok := declared[ShaderConstantHash(c.name)]; ok {
				out.constants = append(out.constants, shaderConstant{name: c.name, at: b, kind: c.kind})
			}
		}
		for _, u := range unread {
			name := u + "_texture_textureIndex"
			if b, ok := declared[ShaderConstantHash(name)]; ok {
				out.constants = append(out.constants, shaderConstant{name: name, at: b, kind: constInt})
			}
		}
		for _, name := range derivedExtraFlags {
			if b, ok := declared[ShaderConstantHash(name)]; ok {
				out.constants = append(out.constants, shaderConstant{name: name, at: b, kind: constInt})
			}
		}
		return out, nil
	}
	return shaderLayout{}, fmt.Errorf("textures %v are no program's", names)
}

// subsetOfNames: every name of sub is a name of super (sub may hold fewer: a shader that binds only
// some of a laid-out program's textures, see the header).
func subsetOfNames(sub, super []string) bool {
	if len(sub) == 0 || len(sub) > len(super) {
		return false
	}
	has := map[string]bool{}
	for _, s := range super {
		has[s] = true
	}
	for _, s := range sub {
		if !has[s] {
			return false
		}
	}
	return true
}

// ReadParticleLook reads the decompressed `prt3` tag `tag` (GlobalID id); `declared` are the
// parameters its shader declares (Game.ShaderParameters), which lay out a shader the reader does not
// hold (nil: none).
func ReadParticleLook(id uint32, tag []byte, declared map[uint32]int) (*ParticleLook, error) {
	n, err := newTagNavigator(tag)
	if err != nil {
		return nil, fmt.Errorf("library: particle %08x: %w", id, err)
	}
	root, err := n.root()
	if err != nil {
		return nil, fmt.Errorf("library: particle %08x: %w", id, err)
	}
	rb := n.bytes(root)
	if len(rb) != prt3RootSize {
		return nil, fmt.Errorf("library: particle %08x: root of %d bytes, %d measured", id, len(rb), prt3RootSize)
	}
	l := &ParticleLook{ID: id, Appearance: uint32(u32(rb, prt3OffAppearance)), RootBlend: int(rb[prt3OffBlend]),
		CenterOffset: [2]float32{finite(f32At(rb, prt3OffCenterOffset)), finite(f32At(rb, prt3OffCenterOffset+4))},
		Constants:    map[string][]float64{}}
	if s, g := tagRef(rb, prt3OffShader); g == groupShader {
		l.Shader = s
	}
	if m, g := tagRef(rb, prt3OffModel); g == GroupParticleModel {
		l.Model = m
	}
	if sp, ns, err := n.records(root, prt3OffSprites, prt3SpriteSize); err == nil && ns >= 1 && len(sp) >= prt3SpriteSize {
		for k := range l.SpriteRect {
			l.SpriteRect[k] = finite(f32At(sp, 4*k))
		}
	}
	post, np, err := n.records(root, prt3OffPostprocess, prt3PostSize)
	if err != nil || np != 1 {
		return nil, fmt.Errorf("library: particle %08x: %d postprocess records (%v)", id, np, err)
	}
	l.Blend = int(post[prt3PostOffBlend])
	postBlock := n.tagBlock(root, prt3OffPostprocess)
	tex, nt, err := n.records(postBlock, prt3PostOffTextures, prt3TextureSize)
	if err != nil {
		return l, fmt.Errorf("library: particle %08x textures: %w", id, err)
	}
	lay, ok := particleShaders[l.Shader]
	if !ok {
		if declared == nil {
			return l, fmt.Errorf("%w: particle %08x, shader %08x", ErrShaderNotLaidOut, id, l.Shader)
		}
		if lay, err = derivedLayout(declared, tex, nt, tracedCores[l.Shader]); err != nil {
			return l, fmt.Errorf("%w: particle %08x, shader %08x: %v", ErrShaderNotLaidOut, id, l.Shader, err)
		}
		if fresnelCores[l.Shader] {
			for _, name := range fresnelConstantNames {
				if b, ok := declared[ShaderConstantHash(name)]; ok {
					kind := constFloat
					if name == "fresnelInvert" {
						kind = constInt
					}
					lay.constants = append(lay.constants, shaderConstant{name: name, at: b, kind: kind})
				}
			}
		}
		if flowCores[l.Shader] {
			for _, c := range flowCoreConstants {
				if lay.has(c.name) {
					continue
				}
				if b, ok := declared[ShaderConstantHash(c.name)]; ok {
					lay.constants = append(lay.constants, shaderConstant{name: c.name, at: b, kind: c.kind})
				}
			}
		}
		l.Derived = true
	}
	l.Program = lay.program
	if nt != len(lay.textures) {
		return l, fmt.Errorf("library: particle %08x: %d textures for %d laid out (%v)", id, nt, len(lay.textures), err)
	}
	constantAt := func(name string) int {
		for _, c := range lay.constants {
			if c.name == name {
				return c.at
			}
		}
		return -1
	}
	for k, name := range lay.textures {
		o := k * prt3TextureSize
		if slot := int(u16(tex, o+prt3TextureOffSlot)); slot != constantAt(name+"_texture_textureIndex") {
			return l, fmt.Errorf("library: particle %08x: texture %d at slot %d, not %s's", id, k, slot, name)
		}
		bm, g := tagRef(tex, o)
		if g != groupBitmap {
			return l, fmt.Errorf("library: particle %08x: texture %s names %08x of group %q", id, name, bm, g)
		}
		l.Textures = append(l.Textures, ParticleTexture{Name: name, Bitmap: bm})
	}
	consts, nc, err := n.records(postBlock, prt3PostOffConsts, prt3ConstantSize)
	if err != nil {
		return l, fmt.Errorf("library: particle %08x constants: %w", id, err)
	}
	for _, c := range lay.constants {
		k := 1
		switch c.kind {
		case constVector:
			k = 4
		case constVector3:
			k = 3
		}
		if c.at+4*k > nc*prt3ConstantSize {
			return l, fmt.Errorf("library: particle %08x: constant %s past the %d bytes", id, c.name, nc*prt3ConstantSize)
		}
		vals := make([]float64, k)
		for i := range vals {
			if c.kind == constInt {
				vals[i] = float64(i32(consts, c.at+4*i))
			} else {
				vals[i] = float64(finite(f32At(consts, c.at+4*i)))
			}
		}
		l.Constants[c.name] = vals
	}
	// LOCAL-CHANGE (infinite-theater-3d onyx): a texture's UV transform its shader does not declare
	// as a parameter is read from the register its record names (prt3TextureOffTransform). The Grad
	// Board's ID columns carry (0.25, 1, 0/0.25/0.5/0.75, 0), one quarter of f5a0c214 each, and its
	// hex grid (5.2, 2, 0, 0), b487572f tiled; without it both drew the whole sheet once.
	for k, name := range lay.textures {
		key := name + "_texture_transform"
		if _, ok := l.Constants[key]; ok {
			continue
		}
		// 0 is no transform register either: register 0 of every laid-out particle shader's $Globals
		// starts with ConstantScreenSize (spriteConstants, bf9d915f's listing), never a UV transform.
		reg := int(u16(tex, k*prt3TextureSize+prt3TextureOffTransform))
		if reg == 0 || reg == 0xffff || (reg+1)*prt3ConstantSize > nc*prt3ConstantSize {
			continue
		}
		vals := make([]float64, 4)
		for i := range vals {
			vals[i] = float64(finite(f32At(consts, reg*prt3ConstantSize+4*i)))
		}
		l.Constants[key] = vals
	}
	return l, nil
}

// ParticleLook reads the particle `id`.
func (gm *Game) ParticleLook(id uint32) (*ParticleLook, error) {
	if grp, _, ok := gm.idx.Lookup(id); !ok || grp != groupParticle {
		return nil, fmt.Errorf("library: %08x is not a %q tag of the modules", id, groupParticle)
	}
	tag, err := gm.idx.Extract(id)
	if err != nil {
		return nil, fmt.Errorf("library: particle %08x: %w", id, err)
	}
	l, err := ReadParticleLook(id, tag, nil)
	if errors.Is(err, ErrShaderNotLaidOut) && l != nil && l.Shader != 0 {
		if declared, perr := gm.ShaderParameters(l.Shader); perr == nil {
			return ReadParticleLook(id, tag, declared)
		}
	}
	return l, err
}

// ShaderParameters reads the parameters a `shdv` tag declares: the StringID of each lowercased name
// -> its byte (root +0x2c, 0x9c a parameter, the byte u16 at +0x94; textures package, layouts.go).
func (gm *Game) ShaderParameters(id uint32) (map[uint32]int, error) {
	tag, err := gm.idx.Extract(id)
	if err != nil {
		return nil, err
	}
	n, err := newTagNavigator(tag)
	if err != nil {
		return nil, err
	}
	root, err := n.root()
	if err != nil {
		return nil, err
	}
	const offParams, paramSize, paramOffByte = 0x2c, 0x9c, 0x94
	b, np, err := n.records(root, offParams, paramSize)
	if err != nil {
		return nil, err
	}
	out := map[uint32]int{}
	for k := 0; k < np; k++ {
		out[uint32(u32(b, k*paramSize))] = int(u16(b, k*paramSize+paramOffByte))
	}
	return out, nil
}

// ShaderConstantHash is the StringID a shader declares a constant under: its lowercased name.
func ShaderConstantHash(name string) uint32 { return HashName(strings.ToLower(name)) }
