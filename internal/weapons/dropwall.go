// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// dropwall.go — the Drop Wall's deployed barrier, read from the game's own object, model and
// shield material, ported from the Library's viewer (infinite-library textures/dropwall.go and
// internal/viewer/web/dropwall.js, commit 84c351c0).
//
// The deployed wall is `bloc 91625e05` (hlmt bd5b23d5, render model `mode e9126718`), the base
// wall object Outlook's pickups (eqip 2974c233) deploy through eqip 686b40c9 (libtool tree
// 91625e05, `know drop wall`). Its shield faces draw `mat 7f25ce10` (and the identical-layout
// b94eaa6e, 75b002b5) on `shdv ba125350`: a 100% self-illuminated, forward-blended energy barrier
// (libtool material 7f25ce10 -shader: blend 9, add_src_times_srcalpha). The model is written as
// an object GLB (AttachmentKey), and the material's bitmaps, $Globals constants and time-driven UV
// scrolls are published here for the view's port of the pixel program (dropWallMaterial3d.ts).
package weapons

import (
	"context"
	"encoding/binary"
	"fmt"
	"log/slog"
	"math"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// dropWallBloc is the deployed base Drop Wall object (`bloc 91625e05`).
const dropWallBloc uint32 = 0x91625e05

// dropWallMaterial is the wall's shield material (`mat 7f25ce10`), the first of the model's three
// ba125350 materials (libtool tree 91625e05).
const dropWallMaterial uint32 = 0x7f25ce10

// dropWallShader is the shader the material must bind (`shdv ba125350`): a sanity check against a
// game update retargeting the material to a shader this port no longer matches.
const dropWallShader uint32 = 0xba125350

// dropWallGlobalsMin is the least $Globals size the port reads (the Library's 544-byte check).
const dropWallGlobalsMin = 544

// dropWallTextures: each sampled role, its $Globals textureIndex byte (MaterialRaw.Textures key),
// its float4 UV transform byte, and the UV set the pixel program samples it on (Library
// textures/dropwall.go dropWallTextures; libtool material 7f25ce10 -shader names each register).
// damage_map_texture (byte 388) is the engine's runtime damage target (bitm 00003b45, a 1x1
// placeholder): an undamaged wall leaves it zero, so it is not exported.
var dropWallTextures = []struct {
	role        string
	slot, xform int
	uv          int
}{
	{"base_background_texture", 76, 96, 0},
	{"base_outline_texture", 120, 144, 1},
	{"base_pattern_texture", 180, 192, 1},
	{"detail_background_mask_texture", 224, 240, 0},
	{"detail_background_erode_texture", 256, 272, 0},
	{"detail_background_gradient_texture", 288, 304, 0},
	{"damage_pattern_texture", 352, 368, 1},
	{"damage_mask_gradient_texture", 396, 416, 0},
	{"distortion_noise_1_texture", 452, 464, 0},
	{"distortion_noise_2_texture", 484, 496, 1},
}

// dropWallScalars: $Globals scalar name -> byte offset (Library textures/dropwall.go).
var dropWallScalars = []struct {
	name string
	byte int
}{
	{"noonExposureMult", 0}, {"midnightExposureMult", 4},
	{"noonExposure", 8}, {"midnightExposure", 12},
	{"radius", 16}, {"transition_phase", 20}, {"hardness", 24},
	{"formation_point_u", 28}, {"formation_point_v", 32},
	{"gradient_point_u", 36}, {"gradient_scale_v", 40},
	{"height_map_strength", 44}, {"random_influence", 48},
	{"random_brightness", 52}, {"inner_edge_threshold", 56},
	{"background_alpha", 112}, {"background_intensity", 116},
	{"base_outline_alpha", 160}, {"outline_alpha_blocking", 164},
	{"base_outline_intensity", 168}, {"outline_transition_delay", 172},
	{"base_outline_threshold", 176},
	{"pattern_alpha", 208}, {"pattern_intensity", 212},
	{"transition_pattern_alpha", 216}, {"pattern_transition_intensity", 220},
	{"detail_background_alpha", 320}, {"detail_background_intensity", 324},
	{"detail_background_pan", 328},
	{"damage_intensity", 348}, {"damage_pattern_alpha", 384},
	{"damage_mask_pan_speed", 432}, {"outer_edge_threshold", 436},
	{"distortion_randomizer_speed", 440}, {"distortion_contribution", 444},
	{"damage_distortion_contribution", 448}, {"distortion_1_intensity", 480},
	{"distortion_2_intensity", 512}, {"shield_degrade_intensity", 516},
	{"shield_degrade_steps", 520}, {"degrade_randomizer_speed", 524},
	{"base_pattern_distortion", 528},
	{"damageMaskMinIntensity", 532}, {"damageMaskMaxIntensity", 536},
	{"damageMaskOverallIntensity", 540},
}

// dropWallColors: $Globals float3 linear RGB name -> byte offset.
var dropWallColors = []struct {
	name string
	byte int
}{
	{"primary_col", 64},
	{"secondary_col", 336},
}

// DropWallTexture is one bound bitmap: its library file, its color space, its static UV
// transform (scale.u, scale.v, offset.u, offset.v) and the UV set it is sampled on.
type DropWallTexture struct {
	File      string     `json:"file"`
	SRGB      bool       `json:"srgb"`
	Transform [4]float32 `json:"transform"`
	UV        int        `json:"uv"`
}

// DropWallAnim is one time-driven UV transform component: texture role, component (0 scale.u,
// 1 scale.v, 2 offset.u, 3 offset.v), the function's input period, and its first periodic
// sub-function (the Library's dropWallAnimations reads the same).
type DropWallAnim struct {
	Target    string  `json:"target"`
	Component int     `json:"component"`
	Period    float32 `json:"period"`
	Wave      int     `json:"wave"`
	Frequency float32 `json:"frequency"`
	Phase     float32 `json:"phase"`
	SubMin    float32 `json:"subMin"`
	SubMax    float32 `json:"subMax"`
	OutMin    float32 `json:"outMin"`
	OutMax    float32 `json:"outMax"`
}

// DropWall is the deployed Drop Wall as the view draws it: its model and its shield material.
type DropWall struct {
	// Bloc: the deployed object's tag id; Model: its GLB's library key (AttachmentKey).
	Bloc  string `json:"bloc"`
	Model string `json:"model"`
	// Material, Shader: the shield material and the shader it binds (hex ids).
	Material string `json:"material"`
	Shader   string `json:"shader"`
	// Additive: the material's blend (9, add_src_times_srcalpha: SRC_ALPHA, ONE).
	Additive bool                       `json:"additive"`
	Textures map[string]DropWallTexture `json:"textures"`
	Scalars  map[string]float32         `json:"scalars"`
	Colors   map[string][3]float32      `json:"colors"`
	Anims    []DropWallAnim             `json:"anims"`
}

// readDropWall writes the deployed wall's GLB and its shield material's textures into dir. It
// answers nil (logged) when the game holds no readable wall: the view then draws no wall
// (never a guessed one).
func readDropWall(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, res *Result) (*DropWall, error) {
	mat, err := readDropWallMaterial(ctx, a, gameRoot, module, dir)
	if err != nil || mat == nil {
		return nil, err
	}
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		return nil, fmt.Errorf("drop wall chain: %w", err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		slog.WarnContext(ctx, "library readers unavailable: no drop wall model", "err", err)
		return nil, nil
	}
	defer func() { _ = gm.Close() }()
	n, err := buildDropWallModel(ctx, a, gm, dir)
	if err != nil {
		slog.WarnContext(ctx, "drop wall model unreadable", "bloc", fmt.Sprintf("%08x", dropWallBloc), "err", err)
		return nil, nil
	}
	if res != nil {
		res.Built++
		res.Bytes += n
	}
	mat.Bloc = fmt.Sprintf("%08x", dropWallBloc)
	mat.Model = AttachmentKey(dropWallBloc)
	return mat, nil
}

// buildDropWallModel writes the wall object's GLB from its model chain (as buildAttachmentModel)
// but leaves its images uncompressed: the view draws every face with the shield port
// (dropWallMaterial3d.ts) and reads only the geometry, so the GLB loads without a KTX2 loader. The
// model (mode e9126718) is 64 triangles on two primitives, mat 7f25ce10 and b94eaa6e, both with
// TEXCOORD_1 (TestDropWallFromGame).
func buildDropWallModel(ctx context.Context, a *himap.Arsenal, gm *library.Game, dir string) (int64, error) {
	c, err := gm.ObjectChain(dropWallBloc, "bloc")
	if err != nil || c.RenderModel == 0 {
		return 0, fmt.Errorf("%w: drop wall %08x has no model chain (%v)", himap.ErrSansModele, dropWallBloc, err)
	}
	m, _, err := a.ObjetMonte(ctx, himap.ModeleMonte{Hlmt: c.Model, Mode: c.RenderModel, Variante: c.Variant}, nil)
	if err != nil {
		return 0, err
	}
	glb, err := paintModelGLB(ctx, m, nil, generatorWeapon, map[string]any{"dropWall": fmt.Sprintf("%08x", dropWallBloc)})
	if err != nil {
		return 0, err
	}
	return writeGLB(dir, AttachmentKey(dropWallBloc), glb)
}

// readDropWallMaterial reads `mat 7f25ce10` through himap.LitMateriauBrut, writing its textures
// into dir; nil (logged) when the material is absent, unreadable or retargeted.
func readDropWallMaterial(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string) (*DropWall, error) {
	matPaths, err := himap.CheminsMateriaux(gameRoot, module)
	if err != nil {
		return nil, fmt.Errorf("drop wall material paths: %w", err)
	}
	matIdx, err := himap.NewModuleIndex(matPaths...)
	if err != nil {
		return nil, fmt.Errorf("drop wall material index: %w", err)
	}
	defer closeModuleIndex(ctx, matIdx)
	tag, err := matIdx.Extract(dropWallMaterial)
	if err != nil {
		slog.WarnContext(ctx, "drop wall material absent", "mat", fmt.Sprintf("%08x", dropWallMaterial), "err", err)
		return nil, nil
	}
	raw, err := himap.LitMateriauBrut(dropWallMaterial, tag)
	if err != nil {
		slog.WarnContext(ctx, "drop wall material unreadable", "mat", fmt.Sprintf("%08x", dropWallMaterial), "err", err)
		return nil, nil
	}
	if raw.Shader != dropWallShader {
		slog.WarnContext(ctx, "drop wall material shader changed", "shader", fmt.Sprintf("%08x", raw.Shader),
			"want", fmt.Sprintf("%08x", dropWallShader))
		return nil, nil
	}
	// blend 9 (libtool material 7f25ce10 -shader); LitMateriauBrut does not carry it.
	return decodeShieldMaterial(ctx, a, effectWriter{a: a, dir: dir, written: map[string]bool{}}, dropWallMaterial, raw, true)
}

// shieldLayout is one energy-shield shader's $Globals layout, against the drop wall's ba125350
// offsets the tables above give.
type shieldLayout struct {
	// shift is added to every ba125350 byte offset.
	shift int
	// exposure: the shader declares the noon/midnight exposure multiplier (bytes 0..15).
	exposure bool
}

// shieldLayouts: the energy-shield shaders the port draws.
//   - ba125350, the drop wall: the tables' own offsets.
//   - fdae8e4d, the Shade Turret's shield plates (mat 80cf223c, cb5263ec): the same fields 16
//     bytes earlier, with no exposure scalars (CONFIRMED, libtool material cb5263ec -shader: radius
//     c[0].x, primary_col c[3].xyz = byte 48, base_background_texture_textureIndex byte 60, every
//     texture slot and transform 16 below the drop wall's, damageMaskOverallIntensity byte 524).
//     Its forward pixel program 703eca94 is the drop wall's 0e8685a3 less exactly the exposure
//     multiplier block (CONFIRMED: same outputs SV_Target0/1, op histograms differ only by 2
//     cbuffer loads, 2 saturates, 1 fdiv, 7 fmul, 3 fadd, 3 fsub, 5 extractvalue), so the port
//     draws it with that multiplier at 1 (noon and midnight multipliers both 1).
var shieldLayouts = map[uint32]shieldLayout{
	dropWallShader: {shift: 0, exposure: true},
	0xfdae8e4d:     {shift: -16, exposure: false},
}

// decodeShieldMaterial turns a raw shield material into the view's parameter set, writing its
// textures through w; nil (logged) when its shader is not a shield layout, its $Globals are short
// or it binds neither a base pattern nor an outline texture.
func decodeShieldMaterial(ctx context.Context, a *himap.Arsenal, w effectWriter, id uint32, raw himap.MaterialRaw, additive bool) (*DropWall, error) {
	lay, ok := shieldLayouts[raw.Shader]
	if !ok {
		slog.WarnContext(ctx, "shield material on an unknown shader", "mat", fmt.Sprintf("%08x", id), "shader", fmt.Sprintf("%08x", raw.Shader))
		return nil, nil
	}
	if len(raw.Constants) < dropWallGlobalsMin+lay.shift {
		slog.WarnContext(ctx, "shield material constants size", "mat", fmt.Sprintf("%08x", id), "got", len(raw.Constants), "want", dropWallGlobalsMin+lay.shift)
		return nil, nil
	}
	dw := decodeShieldConstants(raw.Constants, lay)
	dw.Material = fmt.Sprintf("%08x", id)
	dw.Shader = fmt.Sprintf("%08x", raw.Shader)
	dw.Additive = additive
	for _, tx := range dropWallTextures {
		tid, ok := raw.Textures[tx.slot+lay.shift]
		if !ok || tid == 0 || tid == 0xffffffff {
			continue
		}
		file, _, _, err := w.texture(tid)
		if err != nil {
			slog.WarnContext(ctx, "shield texture unreadable", "mat", fmt.Sprintf("%08x", id), "role", tx.role, "bitm", fmt.Sprintf("%08x", tid), "err", err)
			continue
		}
		srgb, _, err := a.EspaceBitmap(tid)
		if err != nil {
			return nil, fmt.Errorf("shield texture color space %08x: %w", tid, err)
		}
		dw.Textures[tx.role] = DropWallTexture{File: file, SRGB: srgb, Transform: f32x4(raw.Constants, tx.xform+lay.shift), UV: tx.uv}
	}
	if _, ok := dw.Textures["base_pattern_texture"]; !ok {
		if _, ok := dw.Textures["base_outline_texture"]; !ok {
			slog.WarnContext(ctx, "shield material binds no base pattern or outline texture", "mat", fmt.Sprintf("%08x", id))
			return nil, nil
		}
	}
	dw.Anims = decodeShieldAnims(raw.Animated, lay)
	return dw, nil
}

// decodeDropWallConstants reads the named scalars and colors out of the drop wall's $Globals.
// transition_phase (byte 20) is the bloc's deploy progress at runtime (object function 0x4926f1be,
// 0 = unformed): the view drives it from the film's deploy and removal, so its static 0 is kept.
func decodeDropWallConstants(c []byte) *DropWall {
	return decodeShieldConstants(c, shieldLayouts[dropWallShader])
}

// decodeShieldConstants reads the named scalars and colors at the layout's offsets. A layout with
// no exposure scalars gets both multipliers 1 (its program has no multiplier, see shieldLayouts).
func decodeShieldConstants(c []byte, lay shieldLayout) *DropWall {
	dw := &DropWall{Textures: map[string]DropWallTexture{}, Scalars: map[string]float32{}, Colors: map[string][3]float32{}}
	for _, s := range dropWallScalars {
		if s.byte < 16 && !lay.exposure {
			continue
		}
		dw.Scalars[s.name] = f32At(c, s.byte+lay.shift)
	}
	if !lay.exposure {
		dw.Scalars["noonExposureMult"], dw.Scalars["midnightExposureMult"] = 1, 1
		dw.Scalars["noonExposure"], dw.Scalars["midnightExposure"] = 0, 0
	}
	for _, col := range dropWallColors {
		o := col.byte + lay.shift
		dw.Colors[col.name] = [3]float32{f32At(c, o), f32At(c, o+4), f32At(c, o+8)}
	}
	return dw
}

// decodeDropWallAnims keeps the drop wall's time-driven UV scrolls (decodeShieldAnims).
func decodeDropWallAnims(animes []himap.ParametreAnime) []DropWallAnim {
	return decodeShieldAnims(animes, shieldLayouts[dropWallShader])
}

// decodeShieldAnims keeps the material's time-driven UV transform scrolls (input 0: time) on a
// texture role's transform register, as the Library's dropWallAnimations does; object-driven
// functions (transition_phase, and fdae8e4d's distortion and degrade value functions) are left
// at their static values or to the view.
func decodeShieldAnims(animes []himap.ParametreAnime, lay shieldLayout) []DropWallAnim {
	out := []DropWallAnim{}
	for _, p := range animes {
		if p.Entree != 0 || len(p.Fonction.Periodiques) == 0 {
			continue
		}
		var role string
		for _, tx := range dropWallTextures {
			if tx.xform+lay.shift == p.Octet { // Octet: the transform register's byte (himap emissif_fonctions.go)
				role = tx.role
			}
		}
		comp, ok := dropWallComponent[p.Sorte]
		if role == "" || !ok {
			continue
		}
		sub := p.Fonction.Periodiques[0]
		out = append(out, DropWallAnim{Target: role, Component: comp, Period: p.Periode, Wave: sub.Onde,
			Frequency: sub.Frequence, Phase: sub.Phase, SubMin: sub.Min, SubMax: sub.Max,
			OutMin: p.Fonction.Min, OutMax: p.Fonction.Max})
	}
	return out
}

// dropWallComponent: an animated parameter's kind -> the transform component it drives (the
// Library's fn.typ 3..6; himap emissif_fonctions.go's own component table).
var dropWallComponent = map[int]int{
	himap.AnimeEchelleX: 0, himap.AnimeEchelleY: 1, himap.AnimeDecalageX: 2, himap.AnimeDecalageY: 3,
}

func f32At(c []byte, off int) float32 {
	if off < 0 || off+4 > len(c) {
		return 0
	}
	return math.Float32frombits(binary.LittleEndian.Uint32(c[off:]))
}

func f32x4(c []byte, off int) [4]float32 {
	return [4]float32{f32At(c, off), f32At(c, off+4), f32At(c, off+8), f32At(c, off+12)}
}
