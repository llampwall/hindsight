// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"math"

	"github.com/JGtm/halo-infinite-map-images/bitmapdecode"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// TextureSwizzle is how a tracer's pixel program reads a texture: channel i is dot(Rows[i], texel) +
// Add[i], texel being the exported PNG's (R, G, B, A). It is the engine's psTextureInfo swizzle
// (tracerSwizzleRows) composed with how the PNG holds the format's channels (pngSample).
type TextureSwizzle struct {
	Rows [4][4]float32 `json:"rows"`
	Add  [4]float32    `json:"add"`
}

var (
	swzR = [4]float32{1, 0, 0, 0}
	swzG = [4]float32{0, 1, 0, 0}
	swzB = [4]float32{0, 0, 1, 0}
	swzA = [4]float32{0, 0, 0, 1}
	swz0 = [4]float32{}
)

// The swizzle rows the tracer draw 0x142d19830 writes into cbTracerParametersConstants
// psTextureInfo[slot] for each texture, by its bitmap's format word (bitmaps record +0x8): the exe's
// switch 0x143415358 (Library SOLVED "Tracer pixel program", CONFIRMED; `libtool tracer`). The tag
// stores none. Every format the switch does not name takes the identity (0x143415402).
var (
	// swizzleRRR1: r8_unorm_rrr1 (1), r16_float_rrr1 (26), bc4_unorm_rrr1 (44): R,R,R,0 and alpha + 1 (0x143415466).
	swizzleRRR1 = [4][4]float32{swzR, swzR, swzR, swz0}
	// swizzleRRRR: r8_unorm_rrrr (2), bc4_unorm_rrrr (36) (0x1434154b0).
	swizzleRRRR = [4][4]float32{swzR, swzR, swzR, swzR}
	// swizzleRRRG: r8g8_unorm_rrrg (3), bc5_unorm_rrrg (45) (0x143415431).
	swizzleRRRG = [4][4]float32{swzR, swzR, swzR, swzG}
	// swizzleR000: r16_float_r000 (27) (0x143415399).
	swizzleR000 = [4][4]float32{swzR, swz0, swz0, swz0}
	// swizzleRRR0: r16_unorm_rrr0 (32) (0x1434153bf).
	swizzleRRR0 = [4][4]float32{swzR, swzR, swzR, swz0}
	// swizzle000R: bc4_unorm_000r (43) (0x143415499).
	swizzle000R = [4][4]float32{swz0, swz0, swz0, swzR}
	// swizzleIdentity: every other format, bc7, b8g8r8a8, bc1, bc3, bc4_snorm_rrrr (37) and
	// bc5_snorm_rrrg (46) included (0x143415402).
	swizzleIdentity = [4][4]float32{swzR, swzG, swzB, swzA}
)

// tracerSwizzleRows answers 0x143415358's rows and alpha addend (dimensions.w) for bitmap format `format`.
func tracerSwizzleRows(format int) (rows [4][4]float32, alphaAdd float32) {
	switch format {
	case 1, 26, 44:
		return swizzleRRR1, 1
	case 2, 36:
		return swizzleRRRR, 0
	case 3, 45:
		return swizzleRRRG, 0
	case 27:
		return swizzleR000, 0
	case 32:
		return swizzleRRR0, 0
	case 43:
		return swizzle000R, 0
	}
	return swizzleIdentity, 0
}

// bitmapFormatA8 is the format enum's a8_unorm (bitmapdecode): its one channel is alpha.
const bitmapFormatA8 = 0

// pngSample answers the texel the GPU samples from a bitmap of format `format` as an affine map of
// the exported PNG's (R, G, B, A): raw_i = dot(rows[i], png) + add[i]. A one-channel format is
// written R=G=B=value, A=255 (bitmapdecode's mono convention): sampled, an R format reads
// (value, 0, 0, 1) and a8 reads (0, 0, 0, value). Every other format's PNG holds its channels in place.
func pngSample(format int) (rows [4][4]float32, add [4]float32) {
	f, ok := bitmapdecode.Lookup(format)
	if !ok || !f.Mono() {
		return swizzleIdentity, add
	}
	if format == bitmapFormatA8 {
		return [4][4]float32{swz0, swz0, swz0, swzR}, add
	}
	return [4][4]float32{swzR, swz0, swz0, swz0}, [4]float32{0, 0, 0, 1}
}

// tracerTextureSwizzle composes the engine's swizzle for `format` with the PNG's channel layout.
func tracerTextureSwizzle(format int) TextureSwizzle {
	m, alphaAdd := tracerSwizzleRows(format)
	s, s0 := pngSample(format)
	var out TextureSwizzle
	for i := 0; i < 4; i++ {
		for k := 0; k < 4; k++ {
			for j := 0; j < 4; j++ {
				out.Rows[i][k] += m[i][j] * s[j][k]
			}
		}
		for j := 0; j < 4; j++ {
			out.Add[i] += m[i][j] * s0[j]
		}
	}
	out.Add[3] += alphaAdd
	return out
}

// tracerExposure reads a tracer material's manualExposure and exposureAmount from its material
// constants at the $Globals bytes its shader declares (372f7b60: 48 and 52). The pixel program
// (46a77bf5 lines 726-742, Library SOLVED "Tracer pixel program", CONFIRMED) runs
// x = lerp(c, x, exposureAmount) only when manualExposure is nonzero. Without the shader or the
// fields: manual false, amount 1 (the plain exposure).
func tracerExposure(gm *library.Game, m *library.TracerMaterial) (manual bool, amount float32) {
	amount = 1
	if gm == nil || m == nil || m.Shader == 0 {
		return false, amount
	}
	declared, err := gm.ShaderParameters(m.Shader)
	if err != nil {
		return false, amount
	}
	return tracerExposureFields(declared, m)
}

// tracerExposureFields is tracerExposure's read on the shader's declared parameters.
func tracerExposureFields(declared map[uint32]int, m *library.TracerMaterial) (manual bool, amount float32) {
	amount = 1
	off, ok := declared[library.ShaderConstantHash("manualExposure")]
	if !ok {
		return false, amount
	}
	w, ok := m.ConstantWord(off)
	if !ok || w == 0 {
		return false, amount
	}
	if aoff, ok := declared[library.ShaderConstantHash("exposureAmount")]; ok {
		if a, ok := m.ConstantWord(aoff); ok {
			if v := math.Float32frombits(a); !math.IsNaN(float64(v)) && !math.IsInf(float64(v), 0) {
				amount = v
			}
		}
	}
	return true, amount
}
