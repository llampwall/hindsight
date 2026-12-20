// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, 2026-11-29.
//
// Package himap — eau.go : the game's forward water material (Live Fire's Green Bend canal).
//
// Source: infinite-library docs/research/water-dxil.md (the DXC dump of shader 0278b76b's pixel
// program, %TEMP%\infinite-library-dxc\fogcensus\0278b76b_pixel.txt; its $Globals header,
// lines 60-186, gives every byte below). CONFIRMED by that trace:
//   - the program has no reflection term: reflection_map_texture is never sampled and
//     reflection_fresnel_power/scale/bias are never loaded (water-dxil.md §1.1);
//   - its color is the fog-color lerp by water depth (§1.3) composed over a screen-space
//     refraction of the scene behind it (§1.2), plus foam (§1.5);
//   - its SV_Target0 alpha is the literal 1.0 (§1.6): the surface is opaque at the shader level.
//
// A water material is therefore never glass (Materiau.Vitre): the generic see-through
// placeholder reflected Live Fire's overbright sky off it as a white mirror sheet. Its decode
// (Eau) carries the shader's whole $Globals surface (fog, depth, roughness, foam, refraction,
// caustics, normals) into the GLB as extras.eau, under the DXIL's own field names; the two dead
// reflection fields go too, flagged by name, for a future water shader that does read them.
//
// INFERRED: a material's postprocess constants are laid out like the shader's $Globals and its
// texture records are keyed by the byte of each texture's `_textureIndex` field, as hologram.go
// reads the Hologram's (CONFIRMED there, not re-checked on Live Fire's water material). The fields
// are read by byte from the material's own constants, never through its shader's declared
// parameters: 0278b76b collides by raw GlobalID with an unrelated shbc tag in
// pc/globals/common-rtx-new.module, and the group-blind shader lookup (lecteurShaders) reads that
// tag instead, with 0 parameters (water-dxil.md §4.2, KNOWN, not fixed here). The Library has
// not read Live Fire's own values or blend byte yet for the same reason. INFERRED: the material's
// constants array carries every field (as the Hologram's does); if it only carried overrides, an
// unset field would read 0 here, not the shader's default.
//
// Recharge's "pool" shaders (1e9e7a91, 2abae03b) are NOT in shadersEau: water-dxil.md §2 shows
// they are two near-transparent gray layered films over a gray floor, not this water template.
package himap

// shadersEau: the water shaders whose $Globals is the forward water layout below (eauChamps).
// Their materials are water (Materiau.Eau), never glass (Materiau.Vitre).
//
// LOCAL-CHANGE (infinite-theater-3d, 2026-12-20): 0278b76b is a pixel program (shbc) of shdv
// 8d3213b7, not a shdv a material names (libtool `shader 8d3213b7` lists program 0278b76b among its
// pixel programs; its listing is 8d3213b7_0278b76b_pixel.txt). 8d3213b7 is the shdv the Forge
// "Water Plane Reactive" material fb66e945 names; its pixel programs' $Globals (418c8c58,
// c1360103, f31734bc...) are line for line the layout below (CONFIRMED, 114 identical lines, size
// 688). fd9cd8a5 is the same template without vista_fade_distance: every field from byte 368 on
// sits 16 bytes lower (eauDecalageVista, CONFIRMED against its programs' $Globals). Before this,
// both shaders fell to the surface table, which drew waterLayer1_normal_texture (register 40,
// 0x03157fae = waterLayer1_normal_texture_textureIndex) as an albedo.
var shadersEau = map[uint32]bool{
	0x0278b76b: true, // 8d3213b7's pixel program, kept for the decode tests and any material naming it
	0x8d3213b7: true, // Forge Water Plane (Reactive), material fb66e945
	0xfd9cd8a5: true, // the same water without vista_fade_distance (eauDecalageVista)
}

// eauDecalageVista (LOCAL-CHANGE (infinite-theater-3d)): the shaders whose $Globals lacks
// vista_fade_distance (bytes 352..367 of eauChamps' layout), and the shift of every later byte.
var eauDecalageVista = map[uint32]int{0xfd9cd8a5: -16}

// eauTailleMin: the constants array must reach fog_top_down_modifier (612..615), the last of the
// fog fields the base color reads; a shorter array is not the water layout.
const eauTailleMin = 616

// eauOctet (LOCAL-CHANGE (infinite-theater-3d)): byte b of eauChamps' layout in shader s's own
// $Globals; ok false for a field s does not declare.
func eauOctet(s uint32, b int) (int, bool) {
	d, ok := eauDecalageVista[s]
	if !ok || b < 352 {
		return b, true
	}
	if b < 368 {
		return 0, false
	}
	return b + d, true
}

// eauSorte: how a field of the water $Globals is read.
type eauSorte int

const (
	eauReel    eauSorte = iota // float
	eauBool                    // bool (a 32-bit word, nonzero is true): published as 0 or 1
	eauVec2                    // float2
	eauCouleur                 // float3, a linear color (negatives read 0, no upper bound)
)

// eauChamps: every look field of shader 0278b76b's $Globals, by its DXIL name and byte. The
// shadow, world/chunk bbox and per-view fields are left out (not look parameters).
var eauChamps = []struct {
	nom   string
	octet int
	sorte eauSorte
}{
	{"world_to_uv0_scale", 8, eauReel}, {"world_to_uv1_scale", 12, eauReel},
	{"flow_blend_period", 16, eauReel},
	{"waterLayer1_scrolling", 20, eauVec2}, {"waterLayer2_scrolling", 32, eauVec2},
	{"water_normalIntensity", 96, eauReel}, {"water_normal_scrolling_speed", 100, eauReel},
	{"specular_normal_intensity_multiplier", 104, eauReel}, {"normalWarpIntensity", 108, eauReel},
	{"normalIntensityNear", 112, eauReel}, {"normalIntensityFar", 116, eauReel},
	{"normalIntensityStart", 120, eauReel}, {"normalIntensityEnd", 124, eauReel},
	{"packed_noise_speed", 160, eauVec2},
	{"foamLargeFlowSpeed", 192, eauReel}, {"foamSmallFlowSpeed", 224, eauReel},
	{"foamOpacity", 228, eauReel}, {"foamColorTop", 240, eauCouleur}, {"foamNormalIntensity", 252, eauReel},
	{"foamDepthFadeOffset", 256, eauReel}, {"foamDepthFadeRate", 260, eauReel},
	{"foamDepthHeightFade", 264, eauReel}, {"foamContrast", 268, eauReel},
	{"physicsFoamIntensity", 272, eauReel}, {"waveFoamIntensity", 276, eauReel},
	{"waveFoamContrast", 280, eauReel}, {"foam_roughness", 284, eauReel},
	{"foamInputMaskStrength", 288, eauReel}, {"foamDerivativeStrength", 292, eauReel},
	{"foamLargeStrength", 296, eauReel}, {"foamSmallStrength", 300, eauReel},
	{"foamAmount", 304, eauReel}, {"churnAmount", 308, eauReel}, {"maxChurnDepth", 312, eauReel},
	{"churnTint", 316, eauReel}, {"foamLargeWarping", 320, eauReel}, {"foamSmallWarping", 324, eauReel},
	{"use_geonormal", 328, eauBool}, {"water_roughness", 332, eauReel},
	{"surface_energy_loss", 336, eauReel}, {"ripple_intensity", 340, eauReel},
	{"ripple_max_intensity", 344, eauReel}, {"debris_indirect_lighting_strength", 348, eauReel},
	{"vista_fade_distance", 352, eauVec2}, {"vista_fallback_color", 368, eauCouleur},
	{"vistaWaterDepth", 380, eauReel},
	{"water_fade_edge", 416, eauReel}, {"water_fade_edge_reflection", 420, eauReel},
	{"reflection_edge_fade_strength", 424, eauReel}, {"waterEdgeFadeNormal", 428, eauReel},
	{"waterEdgeFadeSpec", 432, eauReel}, {"water_refraction_scale", 436, eauReel},
	{"offscreen_refraction_correction_scale", 440, eauReel}, {"refraction_screen_edge_falloff", 444, eauReel},
	{"refraction_center_falloff", 448, eauReel}, {"refraction_disocclude_distance", 452, eauReel},
	{"water_off", 456, eauVec2}, {"surface_porosity", 464, eauReel},
	{"caustics_color", 496, eauCouleur}, {"caustics_opacity", 508, eauReel}, {"caustics_speed", 512, eauVec2},
	{"caustics_noise_offset_multiplier", 520, eauReel}, {"caustics_depth_falloff", 524, eauReel},
	{"fog_color_top", 544, eauCouleur}, {"fog_color_btm", 560, eauCouleur}, {"fog_color_foam", 576, eauCouleur},
	{"foam_fog_multiply_debris", 588, eauReel}, {"fog_blend_scale", 592, eauReel},
	{"fog_blend_bias", 596, eauReel}, {"fog_cloudiness", 600, eauReel}, {"fog_opacity", 604, eauReel},
	{"fog_opacity_blend", 608, eauReel}, {"fog_top_down_modifier", 612, eauReel},
	// Dead in 0278b76b (water-dxil.md §1.1, never loaded): carried for a water shader that reads them.
	{"reflection_fresnel_power", 624, eauReel}, {"reflection_fresnel_scale", 628, eauReel},
	{"reflection_fresnel_bias", 632, eauReel},
	// Likely vertex-stage (wave height), not traced (water-dxil.md "What was not finished").
	{"hull_turbulence_scale", 636, eauReel}, {"height_displacement_scale", 640, eauReel},
}

// eauTextures: the water's textures, by the DXIL name of their parameter (the `_textureIndex`
// suffix dropped), the byte of that index (the texture record's slot) and of their transform
// register (-1: none declared).
var eauTextures = []struct {
	nom          string
	slot, transf int
}{
	{"waterLayer1_normal_texture", 40, 48}, {"waterLayer2_normal_texture", 64, 80},
	{"packed_noise_texture_texture", 128, 144},
	{"foamMapLarge_texture", 168, 176}, {"foamMapSmall_texture", 196, 208},
	{"globalWaterDepthTexture_texture", 384, 400},
	{"caustics_texture_texture", 468, 480},
	// Read by the program (its green scales the water depth, its red the caustics: 0278b76b_pixel.txt
	// lines 743-849, row 33), though water-dxil.md's table lists it unconfirmed.
	{"occlusion_opacity_mask_texture", 528, -1},
	// Dead in 0278b76b (§1.1): carried by name only.
	{"reflection_map_texture", 616, -1},
}

// Eau is a water material's decode (eau.go): its shader, and its $Globals fields by DXIL name.
type Eau struct {
	Shader uint32
	// Valeurs: the floats and bools (0 or 1).
	Valeurs map[string]float32
	// Vecteurs: the float2 fields (scroll vectors, speeds, distances).
	Vecteurs map[string][2]float32
	// Couleurs: the float3 colors, linear.
	Couleurs map[string][3]float32
	// Textures: the bound bitmaps by parameter name, and each one's transform when declared.
	Textures   map[string]uint32
	Transforms map[string]Transfo
}

// eauDuShader reads the water decode of a material of shader `shader` from its postprocess `pp`:
// nil for a shader outside shadersEau, or a constants array too short for the fog fields.
func eauDuShader(shader uint32, pp postprocessLu) *Eau {
	if !shadersEau[shader] || len(pp.constantes) < eauTailleMin+eauDecalageVista[shader] {
		return nil
	}
	c := lecteurConstantes(pp.constantes)
	e := &Eau{Shader: shader, Valeurs: map[string]float32{}, Vecteurs: map[string][2]float32{},
		Couleurs: map[string][3]float32{}, Textures: map[string]uint32{}, Transforms: map[string]Transfo{}}
	for _, ch := range eauChamps {
		o, ok := eauOctet(shader, ch.octet)
		if !ok {
			continue
		}
		switch ch.sorte {
		case eauReel:
			e.Valeurs[ch.nom] = c.f(o)
		case eauBool:
			e.Valeurs[ch.nom] = 0
			if c.u32(o) != 0 {
				e.Valeurs[ch.nom] = 1
			}
		case eauVec2:
			e.Vecteurs[ch.nom] = [2]float32{c.f(o), c.f(o + 4)}
		case eauCouleur:
			e.Couleurs[ch.nom] = [3]float32{max(c.f(o), 0), max(c.f(o+4), 0), max(c.f(o+8), 0)}
		}
	}
	for _, tx := range eauTextures {
		slot, _ := eauOctet(shader, tx.slot)
		id, ok := pp.textures[slot]
		if !ok || id == 0 {
			continue
		}
		e.Textures[tx.nom] = id
		if tx.transf >= 0 {
			tr, _ := eauOctet(shader, tx.transf)
			e.Transforms[tx.nom] = c.transfo(tr)
		}
	}
	return e
}

// bitmaps: the water's bound bitmaps, without zero (textures_monde.go resoutTextures).
func (e Eau) bitmaps() []uint32 {
	var out []uint32
	for _, id := range e.Textures {
		if id != 0 {
			out = append(out, id)
		}
	}
	return out
}

// couleurBase: a flat stand-in color for a GLB reader that does not draw extras.eau: the shader's
// base color lerp(fog_color_btm, fog_color_top, t) * 0.5 (water-dxil.md §1.3) at t = 0.5.
// INFERRED: the midpoint t is a choice; the real t follows the water's depth per pixel.
func (e Eau) couleurBase() [3]float32 {
	h, b := e.Couleurs["fog_color_top"], e.Couleurs["fog_color_btm"]
	var out [3]float32
	for i := range out {
		out[i] = (h[i] + b[i]) * 0.25
	}
	return out
}

// eauExtras: extras.eau of a water material: its fields by DXIL name, its textures as this
// document's glTF texture indices (each one's four channels kept exact, the role a Hologram's
// textures use), whether each is sRGB, and their transforms as [scale x, scale y, offset x,
// offset y].
func (e *ecrivainMateriaux) eauExtras(w *Eau) (map[string]any, error) {
	tex := map[string]int{}
	srgb := map[string]bool{}
	transforms := map[string][4]float32{}
	for nom, id := range w.Textures {
		t, err := e.couches.texture(e.doc, e.bin, cleImage{id, imageHologram}, e.m.TexturesCouches)
		if err != nil {
			return nil, err
		}
		if t == pasDeTexture {
			continue
		}
		tex[nom] = t
		if src, ok := e.m.TexturesCouches[id]; ok {
			srgb[nom] = src.SRGB
		}
		if tr, ok := w.Transforms[nom]; ok {
			transforms[nom] = [4]float32{tr.Echelle[0], tr.Echelle[1], tr.Decalage[0], tr.Decalage[1]}
		}
	}
	return map[string]any{
		"shader": w.Shader, "values": w.Valeurs, "vectors": w.Vecteurs, "colors": w.Couleurs,
		"textures": tex, "srgb": srgb, "transforms": transforms,
	}, nil
}
