// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// shroud.go — the Shroud Screen's deployed bubble, read from the game's own material and shader.
//
// The bubble (`bloc 26b5e988`, mesh `mode 646070ea`, a double-walled sphere of radius 1.760 u,
// UV0 equirectangular / UV1 polar-planar) draws its one part with `mat c3214bb8`, the only
// material in the installation that binds shader `shdv 5137930f`: a 100% self-illuminated,
// alpha-clipped (not blended) shader with no clustered lighting. Decoded instruction by
// instruction in the infinite-library repo's docs\research\shroud-screen.md (sections 2, 3, 5,
// 7.2, 8 and both addenda); this file reads the same tags the research read and publishes them in
// the shape web/src/features/match-replay/scene3d/shroud3d.ts ports to GLSL. The mesh is not
// carried here (onyx generates the same sphere procedurally, both UV sets, in shroud3d.ts): the
// material's postprocess block (its textures, $Globals constants and 12 animated function
// parameters) is read generically by himap.LitMateriauBrut, the same machinery materiaux.go uses
// for every other material, so no DXIL math is re-implemented in Go — only the register layout the
// research already pinned by name.
package weapons

import (
	"context"
	"encoding/binary"
	"fmt"
	"log/slog"
	"math"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"

	"github.com/llampwall/infinite-theater-3d/internal/ekurport"
)

// shroudMaterial is `mat c3214bb8`, the deployed bubble's only drawn material.
const shroudMaterial uint32 = 0xc3214bb8

// shroudShader is the shader `mat c3214bb8` must bind (`shdv 5137930f`): a sanity check against a
// future game update retargeting the material to a different shader this port no longer matches.
const shroudShader uint32 = 0x5137930f

// shroudBloc is `bloc 26b5e988`, the deployed bubble object: the only tag in the installation that
// populates its `blk6` ("shroud special block") field, whose +0x08 float the research reads as the
// shroud_formation ramp's likely duration (INFERRED seconds; shroud-screen.md section 1.2, addendum
// A.3).
const shroudBloc uint32 = 0x26b5e988

// shroudShellEffect is `effe 6e724bd2`, the deployed bubble's creation/deploy burst: event 3
// (delay 0.1 s, duration 0.4 s) carries the big hex-panel shell (`prt3 e66f1245`, mesh
// `pmdf fbf57d6a`, shader `shdv 84b96a4d`) and a second, bubble-sized mesh on `shdv 83b64e1a`
// (Library docs/research/shroud-screen.md, Addendum B.2-B.3). Read through the Library's effect
// reader (lib_effects.go libEffect), which keeps only the systems a laid-out shader can draw: the
// effect's other systems (shaders e2ec040c, e5202c36, b8c2d808, 06f7d457, dd100af8) are not laid
// out here and are skipped (logged), not guessed.
const shroudShellEffect uint32 = 0x6e724bd2

// shroudBlocBlock is `bloc`'s shroud special block: root+0x664, 0x9c bytes, one element.
const (
	shroudBlocFieldOff  = 0x664
	shroudBlocBlockSize = 0x9c
	shroudBlocTimingOff = 0x08
)

// shroudGlobalsSize is $Globals' byte size for `mat c3214bb8` (46 registers, 736 bytes;
// shroud-screen.md section 2.1).
const shroudGlobalsSize = 736

// shroudDissolveInput is the StringID `mat c3214bb8`'s animated Dissolve parameter reads
// (`0x49e1caad`, murmur3-x86-32 of "shroud_formation"; shroud-screen.md addendum A.2): the bloc's
// own exported object function, not time. onyx's placement code drives it from the bubble's own
// open/close progress in place of the identity function the shader itself declares.
const shroudDissolveInput uint32 = 0x49e1caad

// $Globals byte offsets of mat c3214bb8's 12 texture slots over 9 unique bitmaps (shroud-screen.md
// section 2.2's "texIdx off (reg.c)" column). reflection_map_texture (704) is excluded: it is
// unsampled (a 1x1 black placeholder, bb8c77a7).
const (
	shroudRegMidMask      = 36
	shroudRegMidPattern   = 64
	shroudRegBGMask       = 96
	shroudRegFGMask       = 136
	shroudRegFGPattern    = 176
	shroudRegMidPatternB  = 244
	shroudRegFadeTexture  = 380
	shroudRegDissolve     = 428
	shroudRegDissolve2    = 504
	shroudRegLinesTexture = 544
	shroudRegLinesMask    = 604
	shroudRegWorldPosDist = 672
)

// ShroudTexture is one bound bitmap, a library file read as the shader reads it (section 2.2's
// curve byte: sRGB-decoded on sample, or linear).
type ShroudTexture struct {
	File string `json:"file"`
	SRGB bool   `json:"srgb"`
}

// ShroudTransform is a texture's static UV transform register (section 2.2's "static transform"
// column): scale then offset, KHR_texture_transform order (uv' = uv * Scale + Offset).
type ShroudTransform struct {
	Scale  [2]float32 `json:"scale"`
	Offset [2]float32 `json:"offset"`
}

// ShroudFunction is one of the material's 12 animated function parameters (section 3.2), the
// engine's own mapping function (himap.FonctionJeu) driving one $Globals byte. Kind is himap's
// AnimeValeur..AnimeAlpha enum (0 value, 1 color, 2 scale uniform, 3 scale x, 4 scale y,
// 5 translate x, 6 translate y, 7 frame, 8 alpha); Input is the StringID the function reads (0 =
// time; the Dissolve function instead reads shroudDissolveInput, section 3.2 row 9).
type ShroudFunction struct {
	Target   int               `json:"target"`
	Kind     int               `json:"kind"`
	Input    uint32            `json:"input"`
	Period   float32           `json:"period"`
	Function himap.FonctionJeu `json:"function"`
}

// ShroudMaterial is mat c3214bb8's look as onyx's shader port (shroud3d.ts) draws it.
type ShroudMaterial struct {
	Material string `json:"material"`
	Shader   string `json:"shader"`

	MidMask      ShroudTexture `json:"midMask"`
	MidPattern   ShroudTexture `json:"midPattern"`
	BGMask       ShroudTexture `json:"bgMask"`
	FGMask       ShroudTexture `json:"fgMask"`
	FGPattern    ShroudTexture `json:"fgPattern"`
	MidPatternB  ShroudTexture `json:"midPatternB"`
	FadeTexture  ShroudTexture `json:"fadeTexture"`
	Dissolve     ShroudTexture `json:"dissolveTexture"`
	Dissolve2    ShroudTexture `json:"dissolveTexture2"`
	LinesTexture ShroudTexture `json:"linesTexture"`
	LinesMask    ShroudTexture `json:"linesMaskTexture"`
	WorldPosDist ShroudTexture `json:"worldPosDistTexture"`

	MidMaskTransform      ShroudTransform `json:"midMaskTransform"`
	MidPatternTransform   ShroudTransform `json:"midPatternTransform"`
	BGMaskTransform       ShroudTransform `json:"bgMaskTransform"`
	FGMaskTransform       ShroudTransform `json:"fgMaskTransform"`
	FGPatternTransform    ShroudTransform `json:"fgPatternTransform"`
	MidPatternBTransform  ShroudTransform `json:"midPatternBTransform"`
	FadeTextureTransform  ShroudTransform `json:"fadeTextureTransform"`
	DissolveTransform     ShroudTransform `json:"dissolveTextureTransform"`
	Dissolve2Transform    ShroudTransform `json:"dissolveTexture2Transform"`
	LinesTextureTransform ShroudTransform `json:"linesTextureTransform"`
	LinesMaskTransform    ShroudTransform `json:"linesMaskTextureTransform"`
	WorldPosDistTransform ShroudTransform `json:"worldPosDistTextureTransform"`

	// $Globals constants (section 3.1); colors are linear RGB.
	ACThreshold           float32    `json:"acThreshold"`
	UseFGSetup            bool       `json:"useFGSetup"`
	BGColor               [3]float32 `json:"bgColor"`
	BGPatternDepth        float32    `json:"bgPatternDepth"`
	MidPatternDepth       float32    `json:"midPatternDepth"`
	BGMaskPow             float32    `json:"bgMaskPow"`
	BGMaskMult            float32    `json:"bgMaskMult"`
	FGPatternPow          float32    `json:"fgPatternPow"`
	FGPatternMult         float32    `json:"fgPatternMult"`
	MidPatternPow         float32    `json:"midPatternPow"`
	MidPatternMult        float32    `json:"midPatternMult"`
	FGPatternTint         [3]float32 `json:"fgPatternTint"`
	MidMaskPow            float32    `json:"midMaskPow"`
	MidMaskMult           float32    `json:"midMaskMult"`
	MidPatternBPow        float32    `json:"midPatternBPow"`
	MidPatternBMult       float32    `json:"midPatternBMult"`
	MidPatternTint        [3]float32 `json:"midPatternTint"`
	UseMidSetup           bool       `json:"useMidSetup"`
	UseBGSetup            bool       `json:"useBGSetup"`
	FGMaskPow             float32    `json:"fgMaskPow"`
	FGMaskMult            float32    `json:"fgMaskMult"`
	FGMaskThreshClip      float32    `json:"fgMaskThreshClip"`
	FGMaskThreshSoftness  float32    `json:"fgMaskThreshSoftness"`
	FresnelMin            float32    `json:"fresnelMin"`
	FresnelMax            float32    `json:"fresnelMax"`
	FresnelAlphaExponent  float32    `json:"fresnelAlphaExponent"`
	FresnelIntensity      float32    `json:"fresnelIntensity"`
	FresnelColor          [3]float32 `json:"fresnelColor"`
	AlphaEdgeSteepness    float32    `json:"alphaEdgeSteepness"`
	AlphaEdgePow          float32    `json:"alphaEdgePow"`
	FadeColor             [3]float32 `json:"fadeColor"`
	FadeColorBG           [3]float32 `json:"fadeColorBG"`
	DissolveStatic        float32    `json:"dissolveStatic"`
	Contrast              float32    `json:"contrast"`
	EmissiveColor         [3]float32 `json:"emissiveColor"`
	EmissiveIntensity     float32    `json:"emissiveIntensity"`
	EmissiveMult          float32    `json:"emissiveMult"`
	DissolvePow           float32    `json:"dissolvePow"`
	LinesColorBG          [3]float32 `json:"linesColorBG"`
	LinesMaskColorStatic  [3]float32 `json:"linesMaskColorStatic"`
	LinesTextMultStatic   float32    `json:"linesTextMultStatic"`
	LinesMaskPow          float32    `json:"linesMaskPow"`
	RemapMax              float32    `json:"remapMax"`
	RemapMin              float32    `json:"remapMin"`
	Pow                   float32    `json:"pow"`
	WorldPositionDistMult float32    `json:"worldPositionDistMult"`
	WorldEdgePow          float32    `json:"worldEdgePow"`
	EdgeIntensityMult     float32    `json:"edgeIntensityMult"`

	// Functions: the 12 animated function parameters, routing order (section 3.2).
	Functions []ShroudFunction `json:"functions"`

	// DissolveInput: shroudDissolveInput, named for the client (addendum A.2): the StringID the
	// Dissolve function reads is the bloc's own "shroud_formation" object function, not time.
	DissolveInput uint32 `json:"dissolveInput"`

	// FormationSeconds: bloc 26b5e988's shroud special block timing scalar (blk6+0x08 = 0.25),
	// INFERRED seconds (addendum A.3): the only timing value anywhere in the tag chain, read where
	// it is readable at all; 0 when the bloc tag could not be read (the client then has no spawn
	// ramp duration and should hold the material at rest).
	FormationSeconds float32 `json:"formationSeconds"`

	// ShellEffect: the deploy burst's big hex-panel shell and its bubble-sized companion mesh
	// (shroudShellEffect above), read through the Library's effect reader with the same entries the
	// view already draws for a weapon's shot/idle effects (onyx: lib_effects.go libEffect); nil
	// when the Library's readers are unavailable, or when neither shader lays out (never guessed).
	// Its systems carry their own event delay/duration as read from the `effe` tag, so the client
	// times the shell from the bubble's own deploy start, not a fixed constant.
	ShellEffect *ShotEffect `json:"shellEffect,omitempty"`
}

// readShroud reads the Shroud Screen bubble's material and writes its textures into dir. It
// answers nil (logged) when the game holds no readable material: the view then draws no shader
// port, falling back to nothing drawn for the bubble (never a guess).
func readShroud(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string) (*ShroudMaterial, error) {
	matPaths, err := himap.CheminsMateriaux(gameRoot, module)
	if err != nil {
		return nil, fmt.Errorf("shroud material paths: %w", err)
	}
	matIdx, err := himap.NewModuleIndex(matPaths...)
	if err != nil {
		return nil, fmt.Errorf("shroud material index: %w", err)
	}
	defer func() {
		if cerr := matIdx.Close(); cerr != nil {
			slog.WarnContext(ctx, "closing shroud material index", "err", cerr)
		}
	}()
	tag, err := matIdx.Extract(shroudMaterial)
	if err != nil {
		slog.WarnContext(ctx, "shroud material absent", "mat", fmt.Sprintf("%08x", shroudMaterial), "err", err)
		return nil, nil
	}
	raw, err := himap.LitMateriauBrut(shroudMaterial, tag)
	if err != nil {
		slog.WarnContext(ctx, "shroud material unreadable", "mat", fmt.Sprintf("%08x", shroudMaterial), "err", err)
		return nil, nil
	}
	if raw.Shader != shroudShader {
		slog.WarnContext(ctx, "shroud material shader changed", "mat", fmt.Sprintf("%08x", shroudMaterial),
			"shader", fmt.Sprintf("%08x", raw.Shader), "want", fmt.Sprintf("%08x", shroudShader))
		return nil, nil
	}
	if len(raw.Constants) != shroudGlobalsSize {
		slog.WarnContext(ctx, "shroud material constants size", "got", len(raw.Constants), "want", shroudGlobalsSize)
		return nil, nil
	}

	g := &ShroudMaterial{Material: fmt.Sprintf("%08x", shroudMaterial), Shader: fmt.Sprintf("%08x", shroudShader),
		DissolveInput: shroudDissolveInput}
	w := effectWriter{a: a, dir: dir, written: map[string]bool{}}
	type slot struct {
		reg int
		tex *ShroudTexture
		tf  *ShroudTransform
	}
	slots := []slot{
		{shroudRegMidMask, &g.MidMask, &g.MidMaskTransform},
		{shroudRegMidPattern, &g.MidPattern, &g.MidPatternTransform},
		{shroudRegBGMask, &g.BGMask, &g.BGMaskTransform},
		{shroudRegFGMask, &g.FGMask, &g.FGMaskTransform},
		{shroudRegFGPattern, &g.FGPattern, &g.FGPatternTransform},
		{shroudRegMidPatternB, &g.MidPatternB, &g.MidPatternBTransform},
		{shroudRegFadeTexture, &g.FadeTexture, &g.FadeTextureTransform},
		{shroudRegDissolve, &g.Dissolve, &g.DissolveTransform},
		{shroudRegDissolve2, &g.Dissolve2, &g.Dissolve2Transform},
		{shroudRegLinesTexture, &g.LinesTexture, &g.LinesTextureTransform},
		{shroudRegLinesMask, &g.LinesMask, &g.LinesMaskTransform},
		{shroudRegWorldPosDist, &g.WorldPosDist, &g.WorldPosDistTransform},
	}
	for _, s := range slots {
		tid, ok := raw.Textures[s.reg]
		if !ok {
			slog.WarnContext(ctx, "shroud texture missing", "register", s.reg)
			return nil, nil
		}
		file, _, _, err := w.texture(tid)
		if err != nil {
			slog.WarnContext(ctx, "shroud texture unreadable", "bitm", fmt.Sprintf("%08x", tid), "err", err)
			return nil, nil
		}
		srgb, _, err := a.EspaceBitmap(tid)
		if err != nil {
			return nil, fmt.Errorf("shroud texture color space %08x: %w", tid, err)
		}
		*s.tex = ShroudTexture{File: file, SRGB: srgb}
		if r, ok := raw.TransformReg[s.reg]; ok && r >= 0 {
			*s.tf = readShroudTransform(raw.Constants, r*16)
		} else {
			s.tf.Scale = [2]float32{1, 1}
		}
	}

	decodeShroudConstants(g, raw.Constants)
	g.Functions = decodeShroudFunctions(raw.Animated)
	g.FormationSeconds = readShroudTiming(ctx, a, gameRoot, module)
	g.ShellEffect = readShroudShell(ctx, a, gameRoot, module, dir)
	return g, nil
}

// readShroudShell reads the deploy burst's hex-panel shell (shroudShellEffect) through the
// Library's effect reader; nil (logged) when the Library's readers are unavailable or the effect
// has no system a laid-out shader draws.
func readShroudShell(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string) *ShotEffect {
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		slog.WarnContext(ctx, "shroud shell: search path", "err", err)
		return nil
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		slog.WarnContext(ctx, "library readers unavailable: no shroud shell", "err", err)
		return nil
	}
	defer func() { _ = gm.Close() }()
	w := effectWriter{a: a, dir: dir, written: map[string]bool{}, gm: gm}
	fx, ok, err := w.libEffect(ctx, gm, shroudShellEffect, 0)
	if err != nil {
		slog.WarnContext(ctx, "shroud shell unreadable", "effect", fmt.Sprintf("%08x", shroudShellEffect), "err", err)
		return nil
	}
	if !ok {
		slog.WarnContext(ctx, "shroud shell: no drawable system", "effect", fmt.Sprintf("%08x", shroudShellEffect))
		return nil
	}
	return &fx
}

// readShroudTransform reads a texture's static UV transform (scale.x, scale.y, offset.x, offset.y)
// at byte offset off of the material's constants.
func readShroudTransform(c []byte, off int) ShroudTransform {
	f := func(o int) float32 {
		if o < 0 || o+4 > len(c) {
			return 0
		}
		return math.Float32frombits(binary.LittleEndian.Uint32(c[o:]))
	}
	return ShroudTransform{Scale: [2]float32{f(off), f(off + 4)}, Offset: [2]float32{f(off + 8), f(off + 12)}}
}

// decodeShroudConstants fills g's named $Globals fields from the material's raw constants, at the
// byte offsets shroud-screen.md section 3.1 lists.
func decodeShroudConstants(g *ShroudMaterial, c []byte) {
	f := func(o int) float32 { return math.Float32frombits(binary.LittleEndian.Uint32(c[o:])) }
	rgb := func(o int) [3]float32 { return [3]float32{f(o), f(o + 4), f(o + 8)} }
	b := func(o int) bool { return binary.LittleEndian.Uint32(c[o:]) != 0 }

	g.ACThreshold = f(0)
	g.UseFGSetup = b(4)
	g.BGColor = rgb(16)
	g.BGPatternDepth = f(28)
	g.MidPatternDepth = f(32)
	g.BGMaskPow = f(128)
	g.BGMaskMult = f(132)
	g.FGPatternPow = f(208)
	g.FGPatternMult = f(212)
	g.MidPatternPow = f(216)
	g.MidPatternMult = f(220)
	g.FGPatternTint = rgb(224)
	g.MidMaskPow = f(236)
	g.MidMaskMult = f(240)
	g.MidPatternBPow = f(272)
	g.MidPatternBMult = f(276)
	g.MidPatternTint = rgb(288)
	g.UseMidSetup = b(300)
	g.UseBGSetup = b(304)
	g.FGMaskPow = f(308)
	g.FGMaskMult = f(312)
	g.FGMaskThreshClip = f(316)
	g.FGMaskThreshSoftness = f(320)
	g.FresnelMin = f(324)
	g.FresnelMax = f(328)
	g.FresnelAlphaExponent = f(332)
	g.FresnelIntensity = f(336)
	g.FresnelColor = rgb(340)
	g.AlphaEdgeSteepness = f(352)
	g.AlphaEdgePow = f(356)
	g.FadeColor = rgb(368)
	g.FadeColorBG = rgb(416)
	g.DissolveStatic = f(464)
	g.Contrast = f(468)
	g.EmissiveColor = rgb(480)
	g.EmissiveIntensity = f(492)
	g.EmissiveMult = f(496)
	g.DissolvePow = f(500)
	g.LinesColorBG = rgb(576)
	g.LinesMaskColorStatic = rgb(592)
	g.LinesTextMultStatic = f(640)
	g.LinesMaskPow = f(644)
	g.RemapMax = f(648)
	g.RemapMin = f(652)
	g.Pow = f(656)
	g.WorldPositionDistMult = f(660)
	g.WorldEdgePow = f(664)
	g.EdgeIntensityMult = f(668)
}

// decodeShroudFunctions converts the material's generically-decoded animated parameters
// (himap.ParametreAnime) into the named shape the client reads, in routing order.
func decodeShroudFunctions(animes []himap.ParametreAnime) []ShroudFunction {
	out := make([]ShroudFunction, 0, len(animes))
	for _, p := range animes {
		out = append(out, ShroudFunction{Target: p.Octet, Kind: p.Sorte, Input: p.Entree, Period: p.Periode, Function: p.Fonction})
	}
	return out
}

// readShroudTiming reads bloc 26b5e988's shroud special block timing scalar (blk6+0x08); 0
// (logged) when the bloc tag is unreadable.
func readShroudTiming(ctx context.Context, a *himap.Arsenal, gameRoot, module string) float32 {
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		slog.WarnContext(ctx, "shroud bloc search path", "err", err)
		return 0
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		slog.WarnContext(ctx, "shroud bloc index", "err", err)
		return 0
	}
	defer func() {
		if cerr := ix.Close(); cerr != nil {
			slog.WarnContext(ctx, "closing shroud bloc index", "err", cerr)
		}
	}()
	raw, err := ix.Extract(shroudBloc)
	if err != nil {
		slog.WarnContext(ctx, "shroud bloc absent", "bloc", fmt.Sprintf("%08x", shroudBloc), "err", err)
		return 0
	}
	t, err := ekurport.ParseTag(raw)
	if err != nil {
		slog.WarnContext(ctx, "shroud bloc parse", "err", err)
		return 0
	}
	root, err := t.Root()
	if err != nil {
		slog.WarnContext(ctx, "shroud bloc root", "err", err)
		return 0
	}
	blk, err := root.Block(shroudBlocFieldOff, shroudBlocBlockSize)
	if err != nil || blk.Len() < 1 {
		slog.WarnContext(ctx, "shroud bloc special block", "err", err, "len", blk.Len())
		return 0
	}
	v, err := blk.At(0).F32(shroudBlocTimingOff)
	if err != nil {
		slog.WarnContext(ctx, "shroud bloc timing", "err", err)
		return 0
	}
	return v
}
