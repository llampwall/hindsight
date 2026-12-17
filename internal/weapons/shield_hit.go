// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// shield_hit.go — the Spartan's shield impact, read from the game's own effect generator.
//
// The Spartan's model (`hlmt` 09ab2219) names, in its "shield" damage section's rendering block,
// a third-person impact generator: `efge` 70e04608. A generator draws the shielded object's own
// mesh again with a material whose shader (`shdv` a1a016e3) is a GPU particle shader; its pixel
// shader (`shbc` f863791a, DXIL, disassembled with DXC) composes, per pixel, with N.V the facing
// ratio, uv the mesh's texture coordinates, t the game time:
//
//	edge   = saturate(min(edgeScaleOuter*(N.V - edgeOuter), edgeScaleInner*(N.V - edgeInner)))
//	pmask  = saturate(min(plasmaEdgeScaleOuter*(N.V - plasmaOuter), plasmaEdgeScaleInner*(N.V - plasmaInner)))
//	s      = t * plasmaScrollSpeed
//	p1     = noise1(uv*tile*(noise1UScale, noise1VScale) + s*(1/24, 1/26)).r ^ plasma0Sharpness * plasma0Intensity
//	p2     = noise2(uv*tile*(noise2UScale, noise2VScale) + s*(-1/22, 1/34)).r ^ plasma1Sharpness * plasma1Intensity
//	plasma = saturate(1 - |p1 - p2|) ^ mix(plasmaCenterSharpness, plasmaEdgeSharpness, pmask)   (noiseBlendMode 0)
//	hit    = saturate(1 - |p - impact| / hitRadius) * hitColor
//	out    = edge^4 * edgeColor + flatColor + (mix(plasmaCenterColor, plasmaEdgeColor, pmask) + hit) * plasma
//
// drawn with the generator material's blend mode (additive). The shader's parameters are the
// material's constant buffer ($Globals, 448 bytes, layout from the shader's DXIL reflection): this
// file reads them by that layout. Its GPU properties (the intensities, the colors, the hit radius)
// are each a float4 descriptor: a constant when bit 21 of the uint of its y is set (the value in
// x), otherwise a function of one engine input (bits 17..21 of the uint of its w; the inputs are
// the compute shader's: impact time, shield vitality, damage...). The functions' curves sit in the
// tag too: the material post-process's second constant block is the compute shader's
// `cbPropertiesConstants` (reg 0 the color offset, then 29 function records of 4 registers each).
// A function property's curve is read from it by the compute shader's own evaluation (`readCurve`);
// a property whose evaluation needs more than its one input (a blend of two curves by a second
// input, an add or multiply by another input, an exclusion band, a transition or periodic segment)
// is published with its input and no curve.
package weapons

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/png"
	"log/slog"
	"math"

	"github.com/JGtm/halo-infinite-map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/ekurport"
)

// shieldHitGenerator is the Spartan shield's third-person impact generator (`efge`), named by the
// Spartan model `hlmt` 09ab2219, damage section "shield", rendering[0].
const shieldHitGenerator uint32 = 0x70e04608

// generatorConstantsSize is the byte size of the generator shader's $Globals (DXIL reflection).
const generatorConstantsSize = 448

// The `efge` layout (Z-15 Tag_Structures efge.xml, checked against the live tag: root 80 bytes,
// generator 328): the Generators block in the root, the generator's embedded material (Ekur
// material.rs MaterialTag shifted by its 0x10 tag header to +0x0C), the material's post-process
// (Ekur MaterialPostProcessing: textures at +0x00, material constants at +0x58).
const (
	efgeOffGenerators   = 0x38
	efgeGeneratorStride = 0x148
	genOffFlags         = 0x04 // the generator's flags (Library beam.go beamGenOffFlags)
	genFlagDoubleSided  = 1 << 1
	genOffPostProcess   = 0x3C
	genOffAlphaBlend    = 0x64
	postStride          = 0xA0
	postOffTextures     = 0x00
	postTextureStride   = 0x38
	postTextureOffReg   = 0x2A // the texture's bindless register offset in $Globals (bytes)
	postOffConstants    = 0x58
	postOffProperties   = 0x6C // the compute shader's cbPropertiesConstants, 16-byte registers
	postConstantStride  = 0x10
	alphaBlendAdditive  = 1
)

// The function records of cbPropertiesConstants (the compute shader's s_function_definition):
// record k sits at register 4k+1, as (type, domainMax, rangeMin, rangeMax), (flags, exclusionMin,
// exclusionMax, -), then its two coefficient registers.
const (
	curveRecordRegs   = 4
	curveMaxSegments  = 4 // the shader tests records f..f+3
	curveFlagSaturate = 4
	curveFlagExclude  = 8
)

// The $Globals byte offsets of the generator's three textures' bindless indices (DXIL reflection):
// a material texture lands on the shader texture whose index sits at its register offset.
const (
	regNoise1  = 348
	regNoise2  = 372
	regHitBlob = 436
)

// generatorInputs are the compute shader's property inputs, by index: recentDamage, currentDamage,
// their weighted sum (recentDamageIntensity, currentDamageIntensity), shieldVitality, the view's
// game time, impactTime * inverseHitTime, the system's age, the effect scales A and B.
var generatorInputs = [...]string{"recentDamage", "currentDamage", "damage", "shieldVitality", "gameTime",
	"impactTime", "systemAge", "effectScaleA", "effectScaleB"}

// GeneratorProperty is one GPU property of the generator shader: a constant (Constant set), or a
// function of the engine input Input, with its Curve when this file can evaluate it (nil otherwise).
type GeneratorProperty struct {
	Constant *float32        `json:"constant,omitempty"`
	Input    string          `json:"input,omitempty"`
	Curve    *GeneratorCurve `json:"curve,omitempty"`
	// Combine: the curve's value is then added to (1) or multiplied by (2) the input CombineInput
	// (z & 3 and (z >> 2) & 31 of the descriptor; the Library's ShieldProperty). The health pass's
	// intensities are their curve of effectScaleA times effectScaleA again (efge 89f05d91).
	Combine      int    `json:"combine,omitempty"`
	CombineInput string `json:"combineInput,omitempty"`
}

// GeneratorCurve is a function property's curve, evaluated as the compute shader does: x is the
// input saturated to 0..1; the segment is the first whose DomainMax is >= x (the first one when
// none is); v is the segment's shape at x (absolute x, not relative to the segment), saturated when
// Saturate; the value is RangeMin + (RangeMax - RangeMin) * v. The range and the flags are the
// first record's.
type GeneratorCurve struct {
	RangeMin float32        `json:"rangeMin"`
	RangeMax float32        `json:"rangeMax"`
	Saturate bool           `json:"saturate"`
	Segments []CurveSegment `json:"segments"`
}

// CurveSegment is one record of a curve. Kind: "identity" (v = x), "constant" (v = c0), "linear"
// (v = c0 x + c1), "power" (v = c0 + (c1 - c0) x^c2), "cubic" (v = c0 x^3 + c1 x^2 + c2 x + c3).
type CurveSegment struct {
	Kind         string     `json:"kind"`
	DomainMax    float32    `json:"domainMax"`
	Coefficients [4]float32 `json:"c"`
}

// readCurve reads function record f of the property buffer `props` (raw registers) by the compute
// shader's evaluation. nil: the record is missing, or it needs what a single curve does not carry
// (an exclusion band, a transition or periodic segment).
func readCurve(props []byte, f int) *GeneratorCurve {
	reg := func(r, lane int) (float32, bool) {
		off := r*postConstantStride + lane*4
		if off+4 > len(props) {
			return 0, false
		}
		return math.Float32frombits(binary.LittleEndian.Uint32(props[off:])), true
	}
	base := f*curveRecordRegs + 1
	rangeMin, ok1 := reg(base, 2)
	rangeMax, ok2 := reg(base, 3)
	flags, ok3 := reg(base+1, 0)
	if !ok1 || !ok2 || !ok3 || uint32(flags)&curveFlagExclude != 0 {
		return nil
	}
	c := &GeneratorCurve{RangeMin: rangeMin, RangeMax: rangeMax, Saturate: uint32(flags)&curveFlagSaturate != 0}
	for i := 0; i < curveMaxSegments; i++ {
		r := (f+i)*curveRecordRegs + 1
		typ, ok := reg(r, 0)
		domainMax, ok2 := reg(r, 1)
		if !ok || !ok2 {
			if i == 0 {
				return nil
			}
			break
		}
		var kind string
		switch typ {
		case 0:
			kind = "identity"
		case 1:
			kind = "constant"
		case 2, 3:
			return nil // transition, periodic: not read
		case 4:
			kind = "linear"
		case 9:
			kind = "power"
		default:
			kind = "cubic" // 7, and the shader's fallback for any other type
		}
		s := CurveSegment{Kind: kind, DomainMax: domainMax}
		for k := range s.Coefficients {
			s.Coefficients[k], _ = reg(r+2, k)
		}
		c.Segments = append(c.Segments, s)
		// x never exceeds 1: the records past this one are never selected.
		if domainMax >= 1 {
			break
		}
	}
	return c
}

// bitmapFormatA8 is the bitm format code of a8_unorm (bitmapdecode's table, libtool `bitmap`).
const bitmapFormatA8 = 0

// alphaOnlyTexture writes the a8_unorm bitmap `id` as the GPU samples it, (0, 0, 0, a), as
// fx-<id>-a8.png. The shield generator's pixel program (shbc f863791a) reads component 0 of each
// noise; an a8_unorm view answers 0 there, where the decoder's single-channel image (himap
// Texture.Monocanal) copies the value into R, G and B. efge cae7b355's second noise is bitm
// 00003b45, 1x1 a8_unorm at 1.0: read as white it made the plasma term p1^(4..8), about 0.
func (w effectWriter) alphaOnlyTexture(id uint32) (string, error) {
	file := fmt.Sprintf("fx-%08x-a8.png", id)
	t, _, err := w.a.BitmapParticule(id, 0, effectTextureSide)
	if err != nil {
		return "", fmt.Errorf("bitmap %08x: %w", id, err)
	}
	if w.written[file] {
		return file, nil
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, alphaOnly(t.Image)); err != nil {
		return "", err
	}
	return file, w.write(file, buf.Bytes())
}

// alphaOnly is a single-channel image `img` (its value in R) as an a8 view samples it: rgb 0, alpha the value.
func alphaOnly(img *image.NRGBA) *image.NRGBA {
	out := image.NewNRGBA(img.Bounds())
	for i := 0; i+3 < len(img.Pix); i += 4 {
		out.Pix[i+3] = img.Pix[i]
	}
	return out
}

// GeneratorTexture is one texture of the generator, a library file read as the shader reads it.
type GeneratorTexture struct {
	File string `json:"file"`
	SRGB bool   `json:"srgb"`
}

// ShieldGenerator is a generator's look as the view draws it: its parameters by name (the
// shader's), its blend mode, its textures.
type ShieldGenerator struct {
	Generator string `json:"generator"`
	Additive  bool   `json:"additive"`
	// AlphaBlendMode is the generator material's alpha blend mode (efge generator +0x64: 1 additive,
	// 9 add source times source alpha); DoubleSided its "Double sided" flag (generator +0x04 bit 1).
	AlphaBlendMode int  `json:"alphaBlendMode"`
	DoubleSided    bool `json:"doubleSided"`
	// TintInsteadOfReplace: a color slot tints the property's color instead of replacing it.
	TintInsteadOfReplace bool `json:"tintInsteadOfReplace"`
	// The color slots (0: the property's own color; 1..4: the engine's override colors).
	EdgeColorMode         int `json:"edgeColorMode"`
	PlasmaCenterColorMode int `json:"plasmaCenterColorMode"`
	PlasmaEdgeColorMode   int `json:"plasmaEdgeColorMode"`
	HitColorMode          int `json:"hitColorMode"`
	FlatColorMode         int `json:"flatColorMode"`

	EdgeGlowIntensity         GeneratorProperty `json:"edgeGlowIntensity"`
	PlasmaCenterIntensity     GeneratorProperty `json:"plasmaCenterIntensity"`
	PlasmaEdgeIntensity       GeneratorProperty `json:"plasmaEdgeIntensity"`
	FlatColorIntensity        GeneratorProperty `json:"flatColorIntensity"`
	ExtrusionDistance         GeneratorProperty `json:"extrusionDistance"`
	OscillationAmplitude      GeneratorProperty `json:"oscillationAmplitude"`
	HitIntensity              GeneratorProperty `json:"hitIntensity"`
	HitRadius                 GeneratorProperty `json:"hitRadius"`
	ColorOverrideDesaturation GeneratorProperty `json:"colorOverrideDesaturation"`

	// InverseHitTime scales the time since the impact into the impactTime input.
	InverseHitTime float32 `json:"inverseHitTime"`

	FlatColor [3]float32 `json:"flatColor"`

	EdgeOuterFadeRadius float32 `json:"edgeOuterFadeRadius"`
	EdgeInnerFadeRadius float32 `json:"edgeInnerFadeRadius"`
	EdgeScaleOuter      float32 `json:"edgeScaleOuter"`
	EdgeScaleInner      float32 `json:"edgeScaleInner"`

	NoiseBlendMode        int     `json:"noiseBlendMode"`
	Plasma0Intensity      float32 `json:"plasma0Intensity"`
	Plasma0Sharpness      float32 `json:"plasma0Sharpness"`
	Noise1UScale          float32 `json:"noise1UScale"`
	Noise1VScale          float32 `json:"noise1VScale"`
	Plasma1Intensity      float32 `json:"plasma1Intensity"`
	Plasma1Sharpness      float32 `json:"plasma1Sharpness"`
	Noise2UScale          float32 `json:"noise2UScale"`
	Noise2VScale          float32 `json:"noise2VScale"`
	PlasmaTileScale       float32 `json:"plasmaTileScale"`
	PlasmaScrollSpeed     float32 `json:"plasmaScrollSpeed"`
	PlasmaEdgeSharpness   float32 `json:"plasmaEdgeSharpness"`
	PlasmaCenterSharpness float32 `json:"plasmaCenterSharpness"`
	PlasmaOuterFadeRadius float32 `json:"plasmaOuterFadeRadius"`
	PlasmaInnerFadeRadius float32 `json:"plasmaInnerFadeRadius"`
	PlasmaEdgeScaleInner  float32 `json:"plasmaEdgeScaleInner"`
	PlasmaEdgeScaleOuter  float32 `json:"plasmaEdgeScaleOuter"`
	// The oscillation's noise scale and scroll ( 424 and 428, the vertex program's
	// oscillation reads; infinite-library shieldOffOscTexScale, shieldOffOscScroll).
	OscillationTextureScale float32 `json:"oscillationTextureScale"`
	OscillationScrollSpeed  float32 `json:"oscillationScrollSpeed"`

	UseHitBlob     bool    `json:"useHitBlob"`
	ExposureAmount float32 `json:"exposureAmount"`

	// The four color properties (shown when their slot's mode is 0) and the color table they index.
	EdgeGlowColor   ShieldColor  `json:"edgeGlowColor"`
	PlasmaColor     ShieldColor  `json:"plasmaColor"`
	PlasmaEdgeColor ShieldColor  `json:"plasmaEdgeColor"`
	ImpactColor     ShieldColor  `json:"impactColor"`
	Colors          [][3]float32 `json:"colors"`

	Noise1  GeneratorTexture `json:"noise1"`
	Noise2  GeneratorTexture `json:"noise2"`
	HitBlob GeneratorTexture `json:"hitBlob"`
}

// generatorTag is what a generator tag holds for the view: its blend mode, its material constants
// (the shader's $Globals), its textures by the register they bind.
type generatorTag struct {
	additive    bool
	alphaMode   uint8 // the generator material's alpha blend mode (1 additive, 8 add_src_times_dstalpha, ...)
	doubleSided bool  // the generator's "Double sided" flag
	constants  []byte
	properties []byte         // cbPropertiesConstants, raw registers (empty when the tag has none)
	textures   map[int]uint32 // $Globals register offset -> bitm id
}

// readGeneratorTag walks an `efge` tag down to its first generator's material, whose constant
// buffer ($Globals) is `size` bytes (the generator shader's, from its DXIL reflection).
func readGeneratorTag(raw []byte, size int) (generatorTag, error) {
	return readGeneratorAt(raw, 0, size)
}

// readGeneratorAt is readGeneratorTag for the tag's generator `k`.
func readGeneratorAt(raw []byte, k, size int) (generatorTag, error) {
	t, err := ekurport.ParseTag(raw)
	if err != nil {
		return generatorTag{}, err
	}
	root, err := t.Root()
	if err != nil {
		return generatorTag{}, err
	}
	gens, err := root.Block(efgeOffGenerators, efgeGeneratorStride)
	if err != nil {
		return generatorTag{}, err
	}
	if gens.Len() <= k {
		return generatorTag{}, errors.New("efge: no such generator")
	}
	g := gens.At(k)
	alpha, err := g.U8(genOffAlphaBlend)
	if err != nil {
		return generatorTag{}, err
	}
	posts, err := g.Block(genOffPostProcess, postStride)
	if err != nil {
		return generatorTag{}, err
	}
	if posts.Len() < 1 {
		return generatorTag{}, errors.New("efge: no post-process definition")
	}
	p := posts.At(0)
	consts, err := p.Block(postOffConstants, postConstantStride)
	if err != nil {
		return generatorTag{}, err
	}
	if consts.Len()*postConstantStride != size {
		return generatorTag{}, fmt.Errorf("efge: %d material constants, want %d", consts.Len(), size/postConstantStride)
	}
	c, err := consts.At(0).Bytes(0, size)
	if err != nil {
		return generatorTag{}, err
	}
	flags, err := g.U32(genOffFlags)
	if err != nil {
		return generatorTag{}, err
	}
	out := generatorTag{additive: alpha == alphaBlendAdditive, alphaMode: alpha, doubleSided: flags&genFlagDoubleSided != 0, constants: c, textures: map[int]uint32{}}
	if props, err := p.Block(postOffProperties, postConstantStride); err == nil && props.Len() > 0 {
		if out.properties, err = props.At(0).Bytes(0, props.Len()*postConstantStride); err != nil {
			return generatorTag{}, err
		}
	}
	texs, err := p.Block(postOffTextures, postTextureStride)
	if err != nil {
		return generatorTag{}, err
	}
	for i := 0; i < texs.Len(); i++ {
		e := texs.At(i)
		id, group, ok := e.TagRef(0)
		reg, err := e.U16(postTextureOffReg)
		if !ok || group != himap.GroupeBitmap || err != nil {
			continue
		}
		out.textures[int(reg)] = uint32(id)
	}
	return out, nil
}

// generatorProperty reads the GPU property descriptor (a float4) at `off` in the constants `c`: a
// constant when bit 21 of the uint of its y is set (the value in x), otherwise a function of the
// compute shader input named by bits 17..21 of the uint of its w (`inputs`, that shader's list),
// with its curve from the property buffer `props` when it is a single curve of that input.
func generatorProperty(c []byte, off int, props []byte, inputs []string) GeneratorProperty {
	f := func(o int) float32 { return math.Float32frombits(binary.LittleEndian.Uint32(c[o:])) }
	// The compute shader converts y and w from float to uint before testing their bits.
	if uint32(f(off+4))&(1<<21) != 0 {
		v := f(off)
		return GeneratorProperty{Constant: &v}
	}
	in := int(uint32(f(off+12))>>17) & 31
	p := GeneratorProperty{Input: fmt.Sprintf("#%d", in)}
	if in < len(inputs) {
		p.Input = inputs[in]
	}
	y, z := uint32(f(off+4)), uint32(f(off+8))
	// y&31 names a second curve blended in by a second input: not a single curve, not read. z&3 adds
	// (1) or multiplies (2) the curve by another input, named in Combine and CombineInput. The curve
	// is function z>>17.
	if y&31 == 0 && in < len(inputs) {
		p.Curve = readCurve(props, int(z>>17)&31)
		if c := int(z & 3); c != 0 && p.Curve != nil {
			ci := int(z>>2) & 31
			if c > 2 || ci >= len(inputs) {
				p.Curve = nil // an operation or an input the view does not know: not read
			} else {
				p.Combine, p.CombineInput = c, inputs[ci]
			}
		}
	}
	return p
}

// ShieldColor is a color GPU property: a property as GeneratorProperty decodes it, plus the
// range of the color table it reads (the uint of its w: From = w & 7, To = (w >> 3) & 7). A constant
// color is table entry From; a function color maps its value onto the table from From to To (the
// compute program `shbc 2ed1d211`; the Library's shield_overlay.go, infinite-library 0facd51).
type ShieldColor struct {
	GeneratorProperty
	From int `json:"from"`
	To   int `json:"to"`
}

func generatorColor(c []byte, off int, props []byte) ShieldColor {
	w := uint32(math.Float32frombits(binary.LittleEndian.Uint32(c[off+12:])))
	return ShieldColor{GeneratorProperty: generatorProperty(c, off, props, generatorInputs[:]), From: int(w & 7), To: int(w >> 3 & 7)}
}

// generatorColors reads the color table of the property buffer `props`: register 0's x, as its
// uint bits, is the table's register offset C (a multiple of a function record's four registers);
// the colors are registers C+1 onward, rgb each. An empty buffer has no table.
func generatorColors(props []byte) ([][3]float32, error) {
	out := [][3]float32{}
	n := len(props) / postConstantStride
	if n == 0 {
		return out, nil
	}
	off := int(binary.LittleEndian.Uint32(props))
	if off < 0 || off+1 > n || off%curveRecordRegs != 0 {
		return nil, fmt.Errorf("generator color table at register %d of %d", off+1, n)
	}
	for r := off + 1; r < n; r++ {
		f := func(k int) float32 {
			return math.Float32frombits(binary.LittleEndian.Uint32(props[r*postConstantStride+4*k:]))
		}
		out = append(out, [3]float32{f(0), f(1), f(2)})
	}
	return out, nil
}

// decodeGeneratorConstants reads the generator shader's $Globals `c` by the shader's layout, and
// the function properties' curves from the property buffer `props`. The textures are left to the
// caller.
func decodeGeneratorConstants(c, props []byte) (ShieldGenerator, error) {
	if len(c) != generatorConstantsSize {
		return ShieldGenerator{}, fmt.Errorf("generator constants: %d bytes, want %d", len(c), generatorConstantsSize)
	}
	u := func(off int) uint32 { return binary.LittleEndian.Uint32(c[off:]) }
	f := func(off int) float32 { return math.Float32frombits(u(off)) }
	i := func(off int) int { return int(int32(u(off))) }
	prop := func(off int) GeneratorProperty { return generatorProperty(c, off, props, generatorInputs[:]) }
	colors, err := generatorColors(props)
	if err != nil {
		return ShieldGenerator{}, err
	}
	return ShieldGenerator{
		EdgeGlowColor:             generatorColor(c, 32, props),
		PlasmaColor:               generatorColor(c, 64, props),
		PlasmaEdgeColor:           generatorColor(c, 96, props),
		ImpactColor:               generatorColor(c, 128, props),
		Colors:                    colors,
		TintInsteadOfReplace:      u(12) != 0,
		EdgeColorMode:             i(16),
		PlasmaCenterColorMode:     i(48),
		PlasmaEdgeColorMode:       i(80),
		HitColorMode:              i(112),
		EdgeGlowIntensity:         prop(144),
		PlasmaCenterIntensity:     prop(160),
		PlasmaEdgeIntensity:       prop(176),
		FlatColorIntensity:        prop(192),
		ExtrusionDistance:         prop(208),
		OscillationAmplitude:      prop(224),
		HitIntensity:              prop(240),
		HitRadius:                 prop(256),
		ColorOverrideDesaturation: prop(272),
		InverseHitTime:            f(288),
		EdgeOuterFadeRadius:       f(300),
		EdgeInnerFadeRadius:       f(308),
		EdgeScaleOuter:            f(312),
		EdgeScaleInner:            f(316),
		FlatColorMode:             i(320),
		FlatColor:                 [3]float32{f(324), f(328), f(332)},
		NoiseBlendMode:            i(336),
		Plasma0Intensity:          f(340),
		Plasma0Sharpness:          f(344),
		Noise1UScale:              f(356),
		Noise1VScale:              f(360),
		Plasma1Intensity:          f(364),
		Plasma1Sharpness:          f(368),
		Noise2UScale:              f(380),
		Noise2VScale:              f(384),
		PlasmaTileScale:           f(388),
		PlasmaScrollSpeed:         f(392),
		PlasmaEdgeSharpness:       f(396),
		PlasmaCenterSharpness:     f(400),
		PlasmaOuterFadeRadius:     f(404),
		PlasmaInnerFadeRadius:     f(412),
		PlasmaEdgeScaleInner:      f(416),
		PlasmaEdgeScaleOuter:      f(420),
		OscillationTextureScale:   f(424),
		OscillationScrollSpeed:    f(428),
		UseHitBlob:                u(432) != 0,
		ExposureAmount:            f(444),
	}, nil
}

// readShieldHit reads the Spartan's shield impact generator and writes its textures into dir. It
// answers nil (logged) when the game holds no readable generator: the view then draws no hit.
func readShieldHit(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string) (*ShieldGenerator, error) {
	return readShieldGenerator(ctx, a, gameRoot, module, dir, shieldHitGenerator)
}

// readShieldGenerator reads the shield generator `id` (`efge`) and writes its textures into dir, nil
// (logged) when the game holds no readable one.
func readShieldGenerator(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, id uint32) (*ShieldGenerator, error) {
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		return nil, err
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		return nil, fmt.Errorf("shield tag index: %w", err)
	}
	defer func() {
		if err := ix.Close(); err != nil {
			slog.WarnContext(ctx, "closing shield tag index", "err", err)
		}
	}()
	raw, err := ix.Extract(id)
	if err != nil {
		slog.WarnContext(ctx, "shield generator absent", "efge", fmt.Sprintf("%08x", id), "err", err)
		return nil, nil
	}
	gt, err := readGeneratorTag(raw, generatorConstantsSize)
	if err != nil {
		slog.WarnContext(ctx, "shield generator unreadable", "efge", fmt.Sprintf("%08x", id), "err", err)
		return nil, nil
	}
	g, err := decodeGeneratorConstants(gt.constants, gt.properties)
	if err != nil {
		return nil, err
	}
	g.Generator = fmt.Sprintf("%08x", id)
	g.Additive = gt.additive
	g.AlphaBlendMode = int(gt.alphaMode)
	g.DoubleSided = gt.doubleSided
	w := effectWriter{a: a, dir: dir, written: map[string]bool{}}
	for reg, slot := range map[int]*GeneratorTexture{regNoise1: &g.Noise1, regNoise2: &g.Noise2, regHitBlob: &g.HitBlob} {
		tid, ok := gt.textures[reg]
		if !ok {
			slog.WarnContext(ctx, "shield generator texture missing", "efge", fmt.Sprintf("%08x", id), "register", reg)
			return nil, nil
		}
		var file string
		if format, ok := a.FormatBitmap(tid); ok && format == bitmapFormatA8 {
			file, err = w.alphaOnlyTexture(tid)
		} else {
			file, _, _, err = w.texture(tid)
		}
		if err != nil {
			slog.WarnContext(ctx, "shield generator texture unreadable", "bitm", fmt.Sprintf("%08x", tid), "err", err)
			return nil, nil
		}
		srgb, _, err := a.EspaceBitmap(tid)
		if err != nil {
			return nil, err
		}
		*slot = GeneratorTexture{File: file, SRGB: srgb}
	}
	return &g, nil
}
