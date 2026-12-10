// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// translocator_screen.go — the translocator's "beacon out" screen effect, read from the game's own
// material and shader.
//
// The active effect (86f92e61) carries one screen effect part (`sefc 0d2f4837`, event 0, the same
// 2 s looping event as its shell). The screen effect draws one fullscreen quad with `mat 86fdd6cb`
// (decoder, CONFIRMED; the sefc tag holds that id at +0x58 and +0x60), on shader `shdv 7a97d680`
// (pixel 4b12ba8d), additive by source alpha (the material's blend, root +0x68 = 9). Its program
// reads only its 220-byte $Globals (no view constants, so no exposure): polar coordinates about
// UV_Center, a distortion texture, two colored layers and an alpha mask (translocatorScreen3d.ts
// ports it). Eight animated parameters overwrite $Globals words at runtime; they are read
// generically (himap.ParametreAnime, the routing hologram.go and shroud.go read) and published by
// the name of the field they write. Every value is read by its declared name from the shader
// (library.Game.ShaderParameters), none by a fixed offset.
package weapons

import (
	"context"
	"encoding/binary"
	"fmt"
	"log/slog"
	"math"
	"sort"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// translocatorScreenMaterial is the beacon-out screen effect's material (`mat 86fdd6cb`).
const translocatorScreenMaterial uint32 = 0x86fdd6cb

// translocatorScreenShader is the shader the material must bind (`shdv 7a97d680`): a check against a
// game update retargeting the material to a program this port no longer matches.
const translocatorScreenShader uint32 = 0x7a97d680

// screenGroup is the effect part group of a screen effect.
const screenGroup = "sefc"

// screenValues are the program's scalar and vector fields, by declared name, and their float count
// (the pixel program's $Globals reflection, 7a97d680_4b12ba8d_pixel.txt).
var screenValues = map[string]int{
	"Vignette_Mask_Mult": 1, "Vignette_Mask_Pow": 1, "UV_Center": 2, "alpha_mult": 1,
	"Texture02_mult": 1, "Texture01_mult": 1, "Texture02_color": 3, "Texture01_color": 3,
	"Tex_01_UV_Dist": 1, "Final_Mult": 1, "Texture01_Pow": 1, "Alpha_Pow": 1,
}

// screenFlags are the program's bools (a nonzero word is true).
var screenFlags = []string{"Albedo_Mult_Vignette", "Text01_PolarUVs", "Text02_PolarUVs", "Tex01_UVDistortion"}

// screenTextures are the textures the program samples (reflection_map_texture, also declared, is
// not sampled).
var screenTextures = []string{"Texture01_texture", "Texture02_texture", "UV_Distort_01_texture", "Texture_Alpha_texture"}

// TranslocatorScreen is the beacon-out screen effect as translocatorScreen3d.ts draws it.
type TranslocatorScreen struct {
	Effect   string `json:"effect"`
	Screen   string `json:"screen"`
	Material string `json:"material"`
	Shader   string `json:"shader"`
	// Event, Delay, Duration: the screen effect part's event in the active effect.
	Event    int        `json:"event"`
	Delay    [2]float32 `json:"delay"`
	Duration [2]float32 `json:"duration"`
	// Values and Flags: the material's stored $Globals, by declared name.
	Values map[string][]float32 `json:"values"`
	Flags  map[string]bool      `json:"flags"`
	// Textures: the sampled textures, by declared name; Transforms: each one's UV transform
	// (scale u, scale v, offset u, offset v).
	Textures   map[string]IdleTexture `json:"textures"`
	Transforms map[string][4]float32  `json:"transforms"`
	// Functions: the animated parameters, routing order.
	Functions []ScreenFunction `json:"functions"`
}

// ScreenFunction is one animated parameter of the screen effect's material: the engine's mapping
// function writing the field Target (a name of Values, or of Transforms for a texture's transform)
// at each frame. Kind is himap's AnimeValeur..AnimeAlpha (0 value, 1 color, 2 scale uniform,
// 3 scale x, 4 scale y, 5 offset x, 6 offset y). Input: "" for time (the input is seconds / Period),
// else the object function it reads (847274c8 here: INFERRED, the equipment's 0..1 active value).
type ScreenFunction struct {
	Target   string                  `json:"target"`
	Kind     int                     `json:"kind"`
	Input    string                  `json:"input,omitempty"`
	Period   float32                 `json:"period"`
	Function himap.FonctionParticule `json:"function"`
}

// translocatorScreen reads the screen effect of active effect `id`; nil (logged) when the effect has
// no screen part, or its material is not the program this port draws.
func (r shotReader) translocatorScreen(ctx context.Context, id uint32) (*TranslocatorScreen, error) {
	if r.gm == nil || r.gameRoot == "" {
		return nil, nil
	}
	key := fmt.Sprintf("%08x", id)
	fx, err := r.gm.ParticleEffect(id)
	if fx == nil {
		slog.WarnContext(ctx, "translocator active effect unreadable", "effe", key, "err", err)
		return nil, nil
	}
	var part *library.EffectPart
	for i := range fx.Parts {
		if fx.Parts[i].Group == screenGroup {
			part = &fx.Parts[i]
			break
		}
	}
	if part == nil {
		slog.WarnContext(ctx, "translocator active effect: no screen effect", "effe", key)
		return nil, nil
	}
	raw, err := r.screenMaterial(ctx)
	if raw == nil || err != nil {
		return nil, err
	}
	declared, err := r.gm.ShaderParameters(raw.Shader)
	if err != nil {
		slog.WarnContext(ctx, "translocator screen shader unreadable", "shader", fmt.Sprintf("%08x", raw.Shader), "err", err)
		return nil, nil
	}
	s, err := r.screenFrom(raw, declared)
	if err != nil {
		slog.WarnContext(ctx, "translocator screen: not the 7a97d680 program", "err", err)
		return nil, nil
	}
	tids := map[string]uint32{}
	for name, tid := range s.tids {
		tids[name] = tid
	}
	if s.out.Textures, err = r.w.generatorTextures(tids); err != nil {
		return nil, err
	}
	s.out.Effect, s.out.Screen = key, fmt.Sprintf("%08x", part.ID)
	s.out.Event, s.out.Delay, s.out.Duration = part.Event, part.Delay, part.Duration
	return s.out, nil
}

// screenMaterial reads the screen effect's material; nil (logged) when absent or on another shader.
func (r shotReader) screenMaterial(ctx context.Context) (*himap.MaterialRaw, error) {
	paths, err := himap.CheminsMateriaux(r.gameRoot, r.module)
	if err != nil {
		return nil, fmt.Errorf("translocator screen material paths: %w", err)
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		return nil, fmt.Errorf("translocator screen material index: %w", err)
	}
	defer closeModuleIndex(ctx, ix)
	tag, err := ix.Extract(translocatorScreenMaterial)
	if err != nil {
		slog.WarnContext(ctx, "translocator screen material absent", "mat", fmt.Sprintf("%08x", translocatorScreenMaterial), "err", err)
		return nil, nil
	}
	raw, err := himap.LitMateriauBrut(translocatorScreenMaterial, tag)
	if err != nil || raw.Shader != translocatorScreenShader {
		slog.WarnContext(ctx, "translocator screen material unreadable", "mat", fmt.Sprintf("%08x", translocatorScreenMaterial),
			"shader", fmt.Sprintf("%08x", raw.Shader), "err", err)
		return nil, nil
	}
	return &raw, nil
}

// screenRead is a screen material read by name, its textures still bitmap ids.
type screenRead struct {
	out  *TranslocatorScreen
	tids map[string]uint32
}

// screenField is a $Globals field a function can write: its name, first byte and size.
type screenField struct {
	name       string
	start, end int
}

// screenFrom reads material `raw` by the names `declared` (StringID hash -> $Globals byte for a value,
// declaration rank for a texture) gives.
func (r shotReader) screenFrom(raw *himap.MaterialRaw, declared map[uint32]int) (screenRead, error) {
	out := &TranslocatorScreen{Material: fmt.Sprintf("%08x", translocatorScreenMaterial), Shader: fmt.Sprintf("%08x", raw.Shader),
		Values: map[string][]float32{}, Flags: map[string]bool{}, Transforms: map[string][4]float32{}, Functions: []ScreenFunction{}}
	c := raw.Constants
	word := func(o int) uint32 { return binary.LittleEndian.Uint32(c[o:]) }
	at := func(name string, n int) (int, error) {
		o, ok := declared[library.ShaderConstantHash(name)]
		if !ok || o%4 != 0 || o+4*n > len(c) {
			return 0, fmt.Errorf("field %s not declared or out of $Globals (%d bytes)", name, len(c))
		}
		return o, nil
	}
	var fields []screenField
	for name, n := range screenValues {
		o, err := at(name, n)
		if err != nil {
			return screenRead{}, err
		}
		v := make([]float32, n)
		for k := range v {
			v[k] = math.Float32frombits(word(o + 4*k))
		}
		out.Values[name] = v
		fields = append(fields, screenField{name, o, o + 4*n})
	}
	for _, name := range screenFlags {
		o, err := at(name, 1)
		if err != nil {
			return screenRead{}, err
		}
		out.Flags[name] = word(o) != 0
	}
	// A texture's declared value is its rank among the bound textures; the material's postprocess
	// block keys them by the byte of their index field, in the same order.
	bytes := make([]int, 0, len(raw.Textures))
	for b := range raw.Textures {
		bytes = append(bytes, b)
	}
	sort.Ints(bytes)
	tids := map[string]uint32{}
	for _, name := range screenTextures {
		k, ok := declared[library.ShaderConstantHash(name)]
		if !ok || k < 0 || k >= len(bytes) {
			return screenRead{}, fmt.Errorf("texture %s not declared or not bound (%d bound)", name, len(bytes))
		}
		b := bytes[k]
		tids[name] = raw.Textures[b]
		reg, ok := raw.TransformReg[b]
		if !ok || reg < 0 || reg*16+16 > len(c) {
			return screenRead{}, fmt.Errorf("texture %s has no transform", name)
		}
		var xf [4]float32
		for i := range xf {
			xf[i] = math.Float32frombits(word(reg*16 + 4*i))
		}
		out.Transforms[name] = xf
		fields = append(fields, screenField{name, reg * 16, reg*16 + 16})
	}
	for _, p := range raw.Animated {
		target := ""
		for _, f := range fields {
			if p.Octet >= f.start && p.Octet < f.end {
				target = f.name
			}
		}
		if target == "" {
			return screenRead{}, fmt.Errorf("animated parameter writes byte %d, no field there", p.Octet)
		}
		fn, err := library.DecodeMappingFunction(nil, p.Donnees)
		if err != nil {
			return screenRead{}, fmt.Errorf("animated parameter on %s: %w", target, err)
		}
		sf := ScreenFunction{Target: target, Kind: p.Sorte, Period: p.Periode, Function: particleFunctions(map[string]library.MappingFunction{"f": fn})["f"]}
		if p.Entree != 0 {
			sf.Input = fmt.Sprintf("%08x", p.Entree)
		}
		out.Functions = append(out.Functions, sf)
	}
	return screenRead{out: out, tids: tids}, nil
}
