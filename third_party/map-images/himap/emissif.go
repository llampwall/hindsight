// Package himap — emissif.go : ce qu'un materiau emet de lui-meme (lampes, bandeaux, ecrans).
//
// Comme pour la decoupe et les couches, le sens des constantes du postprocess depend du shader ;
// la table vient de `TheHaloArchive/ekur` (`ekur_materials`), valeurs relues sur Recharge :
//
//	illum_full       couleur (3 f32) a +0, intensite a +12
//	diffuse_emissive teinte d'auto-illumination (3 f32) a +224, quantite a +236, intensite a +240
//	illum            (LOCAL-CHANGE (infinite-theater-3d)) couleur (3 f32) a +32, intensite a +44,
//	                 masquee par sa carte de couleur (emplacement 0)
//	energie          (LOCAL-CHANGE (infinite-theater-3d)) intensity at +92 (the declared
//	                 `emissive_intensity` parameter), the color in its one-pixel tint map
//	                 (slot 68); the Sentinel Beam's energy parts
//
// La force emise est intensite x quantite (diffuse_emissive) ou l'intensite seule (illum_full) :
// des valeurs HDR du jeu, de 1 a plus de 1 000, qu'une visionneuse comprime. La texture
// d'auto-illumination de diffuse_emissive (emplacement 244) n'est pas lue : sur Recharge elle
// designe le plus souvent une texture par defaut du moteur, absente des modules de la carte.
//
// LOCAL-CHANGE (infinite-theater-3d): the other shaders that emit are read by the names of their
// declared parameters (formesEmissives): neon and light strips, screens, holographic signs and
// hologram projectors.
package himap

import (
	"encoding/binary"
	"math"
)

// Emissif : la lumiere propre d'un materiau. Couleur LINEAIRE, Force multiplie la couleur.
type Emissif struct {
	Couleur [3]float32
	Force   float32
	// Bitmap (LOCAL-CHANGE (infinite-theater-3d)): the self-illumination texture that masks the
	// light (diffuse_emissive slot 244, on the color map's coordinates); 0 when none. When the
	// modules do not hold it (an engine default), the light stays uniform.
	Bitmap uint32
	// Transfo (LOCAL-CHANGE (infinite-theater-3d)): the texture's coordinate transform (scale,
	// offset) from its register; nil for the shaders read at fixed offsets (no transform read).
	Transfo *Transfo
	// Image (LOCAL-CHANGE (infinite-theater-3d)): the texture is a picture (a sign, a screen, a
	// hologram's emblem) rather than a light mask: a viewer keeps its brightness readable instead of
	// letting it bloom (formesEmissives).
	Image bool
	// Opacite (LOCAL-CHANGE (infinite-theater-3d, onyx), infinite-library 96c132f): the shader's
	// decoded opacity constant in [0, 1] (1 when the shader declares no opacity parameter). On
	// alpha-blended see-through emitters such as shdv 8d92ecba, coverage alpha is saturate(Opacite * mask).
	Opacite float32
	// MasqueVert (LOCAL-CHANGE (infinite-theater-3d, onyx), infinite-library 96c132f): true when
	// the pixel shader takes both its emission and its coverage alpha from the emissive map's green
	// channel (verified in DXIL shbc fa3ea30f of shdv 8d92ecba: SV_Target0.a = saturate(opacity * mask)
	// even when the texture's alpha channel is 255).
	MasqueVert bool
	// Animations (LOCAL-CHANGE (infinite-theater-3d)): how the game moves this light over time
	// (emissif_fonctions.go); nil when it is still.
	Animations []AnimationEmissive
	// Objets (LOCAL-CHANGE (infinite-theater-3d)): object-driven color mappings.
	Objets []ObjetEmissif
	// Images (LOCAL-CHANGE (infinite-theater-3d)): the light's picture is one image of its
	// multi-image bitmap, picked by an object input (a weapon's ammo counter digits,
	// emissif_fonctions.go); nil otherwise.
	Images *ImagesEmissives
	// CanalMasque (LOCAL-CHANGE (infinite-theater-3d)): non-zero when Bitmap is a coating mask
	// (Mask0 or Mask1) whose RGB channels carry separate zone weights rather than an RGB color
	// map: bits 0, 1, 2 select R, G, B (MasqueCanalR, MasqueCanalV, MasqueCanalB). Decoded from
	// style_info -> mwsy -> mwpl (+0x28 emissive_intensity, +0x2C emissive_amount) -> mwsw
	// color variant, matching DXIL shbc 20a7e4f9 (shdv 0x078dc2bf).
	CanalMasque uint8
	// CanalRouge (LOCAL-CHANGE (infinite-theater-3d, onyx)): the shader multiplies its light by the
	// Bitmap's red channel alone (diffuse_emissive 3c7906af), not by its RGB: the GLB writes that
	// channel as a grey mask (glb.go, roleEmissionCanal(MasqueCanalR)).
	CanalRouge bool
	// Bordure (LOCAL-CHANGE (infinite-theater-3d, onyx)): the holographic sign shader's
	// border_edge_map and its floor terms (shaderEnseigneHolo, bordureEnseigne); nil for every
	// other shader, or when the material binds no border texture.
	Bordure *BordureEmissive
	// ImageRGB (LOCAL-CHANGE (infinite-theater-3d)): the shader samples the picture's RGB and
	// never weights the light by its alpha (shaderEnseigneHolo with enable_stereoscopic 0: the
	// alpha is read on the stereoscopic branch only, 06434015:707-793). The GLB then writes the
	// picture's RGB as it is (imageEmissionEcran), not folded by its alpha (imageEmissionAlpha):
	// Streets' GAUSS ad 8767c413 (picture 96380e41, alpha p50 0.11 under a yellow RGB) drew dark.
	ImageRGB bool
	// Ecran (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screens and lit panels family
	// (shader 170fd0e8): its picture is sampled on the mesh's third UV set (UV2) and masked by
	// its control map's blue channel squared, and its light is BLENDED in by Montant, not
	// multiplied (DXIL 01f8ba5a, lines 721-738 and 2140-2162).
	Ecran bool
	// Montant (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screen family's base_emissive_amount
	// clamped to [0, 1], the blend weight between the lit surface and the lit picture
	// (01f8ba5a:2140-2162). Zero for every other family.
	Montant float32
	// JeuBitmap (LOCAL-CHANGE (infinite-theater-3d, onyx)): the coordinate set the Bitmap is
	// sampled on; 0 (the zero value) for the families that read their texture on the color map's
	// coordinates.
	JeuBitmap int
	// Scanline (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screen family's scanline term
	// (scanlineEcran); nil for every other family, and when the material binds no scanline
	// texture (then the engine samples its default white picture: the scan term is remap white
	// plus black).
	Scanline *ScanlineEmissive
	// Controle (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screen family's control map
	// (controleEcran), whose blue channel cb masks the picture (cb^2) and the lit surface under it
	// (1 - cb); nil for every other family, and when the material binds no control map.
	Controle *ControleEcran
	// octets (LOCAL-CHANGE (infinite-theater-3d)): the constants the light was read from, for its
	// animated parameters.
	octets cibleEmissive
}

// BordureEmissive (LOCAL-CHANGE (infinite-theater-3d, onyx)): what shader 6eb5a1b6's forward
// program (shbc 06434015, infinite-library docs/research/buena-wall.md section 2) multiplies and
// floors its light with, beside the color, intensity and opacity the form already reads:
//
//	raw = color_tint x border_edge_map.r x scan x intensity
//	      x max(taps, min_value, border_edge_intensity x border_edge_map.g) x min(1, opacity)
//
// The texture is sampled on the mesh's second coordinate set (UV1, glTF TEXCOORD_1) through its
// own transform register. SRGB (the bitmap's curve byte, Texture.SRGB) is read at export time.
type BordureEmissive struct {
	Bitmap  uint32
	Transfo Transfo
	// Plancher: min_value, the floor of the picture's taps.
	Plancher float32
	// IntensiteBord: border_edge_intensity, the floor's border term (times border_edge_map.g); 0
	// when the shader does not declare the name.
	IntensiteBord float32
}

// ScanlineEmissive (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screens family's scanline
// term, the factor the game multiplies its emissive picture by (DXIL 01f8ba5a, lines 721-738):
//
//	scan = base_scanline_map_texture.g x base_scanline_remap_white + base_scanline_remap_black
//
// The bitmap is sampled on the mesh's third UV set (UV2) at
// (uv2 + base_scanline_panning_speed x GameTime) times the transform.
type ScanlineEmissive struct {
	Bitmap  uint32
	Transfo Transfo
	// Panning: base_scanline_panning_speed, the UV drift per second (GameTime); 0 when the
	// shader does not declare the name.
	Panning float32
	// Blanc: base_scanline_remap_white, the picture's green multiplied to; 1 when undeclared.
	Blanc float32
	// Noir: base_scanline_remap_black, added to the picture; 0 when undeclared.
	Noir float32
}

// shaderEnseigneHolo (LOCAL-CHANGE (infinite-theater-3d, onyx)): the additive holographic sign
// shader (Streets' BUENA LED wall, six coplanar layers of it). Its $Globals, read from DXIL by the
// decoder (buena-wall.md section 2): color_tint +32, intensity +44, opacity +48, min_value +104,
// border_edge_map_texture's texture index at +108 and its transform at +128 (register 8). As for
// the other textures of this layout (emissive map slot 0 with its transform at +16, scanline map
// slot 64 with +80), the texture's postprocess slot is the byte of its texture index.
const (
	// jeuUVBordure: the border mask's coordinate set, the game's UV1 (0-based, as the decoder's
	// UV0 / UV2 of the same program's parallax and scanline taps), glTF TEXCOORD_1.
	jeuUVBordure            = 1
	shaderEnseigneHolo      = 0x6eb5a1b6
	enseigneOctetMinValue   = 104
	enseigneEmplacementBord = 108
	// nomBorderEdgeIntensity: border_edge_intensity (the decoder's $Globals name; its byte is not
	// given there, so it is read by name).
	nomBorderEdgeIntensity = 0x59076bd8
	// enseigneOctetStereo: enable_stereoscopic, a bool at $Globals +148 (libtool shader 6eb5a1b6
	// -head, every pixel program). Only its branch reads the picture's alpha.
	enseigneOctetStereo = 148
)

// ecranEmplacementScanline (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screens family's
// base_scanline_map_texture slot, the byte of its texture index in the shader's $Globals (01f8ba5a
// reflection, line 156). As for the other sampler entries of this layout, the name does not
// resolve by text, so the slot is read at its fixed byte.
const ecranEmplacementScanline = 156

// ecranEmplacementControle (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screens family's
// base_control_map_texture slot, the byte of its texture index in the shader's $Globals (01f8ba5a
// reflection: base_control_map_texture_textureIndex at offset 68, its transform at 80).
const ecranEmplacementControle = 68

// jeuUVControleEcran (LOCAL-CHANGE (infinite-theater-3d, onyx)): the coordinate set the screens
// family samples its control map on, the mesh's first (TEXCOORD0: 01f8ba5a:650-656, input row 1
// times the register-5 transform).
const jeuUVControleEcran = 0

// ControleEcran (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screens family's control map
// (DXIL 01f8ba5a): cb = base_control_map.b, sampled on UV0 through its transform (650-656), masks
// the picture by cb^2 and the lit surface under it by (1 - cb) (2140-2162). Its other channels
// are the surface's: roughness = r x base_roughness_white + base_roughness_black (198-199), the
// metal mask a (f0 = lerp(0.04, albedo, a), 245-256) and the occlusion g (min with the screen's
// own occlusion, 257).
type ControleEcran struct {
	Bitmap  uint32
	Transfo Transfo
	// RugositeBlanc, RugositeNoir: base_roughness_white and base_roughness_black ($Globals 96 and
	// 100); 1 and 0 (the red channel as it is) when the shader does not declare the name.
	RugositeBlanc, RugositeNoir float32
}

// controleEcran (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screens family's control map; nil
// when the material binds none (cb is then 1, the picture unmasked).
func controleEcran(params ParametresShader, pp postprocessLu, c lecteurConstantes) *ControleEcran {
	id, lie := pp.textures[ecranEmplacementControle]
	if !lie {
		return nil
	}
	k := &ControleEcran{Bitmap: id, Transfo: pp.transfo(ecranEmplacementControle, c), RugositeBlanc: 1}
	if o, ok := octetParam(params, nomBaseRoughnessWhite); ok && o+4 <= len(pp.constantes) {
		k.RugositeBlanc = c.f(o)
	}
	if o, ok := octetParam(params, nomBaseRoughnessBlack); ok && o+4 <= len(pp.constantes) {
		k.RugositeNoir = c.f(o)
	}
	return k
}

// bitmaps (LOCAL-CHANGE (infinite-theater-3d, onyx)): every texture the light samples (its picture,
// a sign's border, a screen's scanline and control map), for the build to read; 0 entries dropped.
func (e *Emissif) bitmaps() []uint32 {
	var out []uint32
	add := func(id uint32) {
		if id != 0 {
			out = append(out, id)
		}
	}
	add(e.Bitmap)
	if e.Bordure != nil {
		add(e.Bordure.Bitmap)
	}
	if e.Scanline != nil {
		add(e.Scanline.Bitmap)
	}
	if e.Controle != nil {
		add(e.Controle.Bitmap)
	}
	return out
}

// bordureEnseigne (LOCAL-CHANGE (infinite-theater-3d, onyx)) completes the light emissifParNoms
// read for a material of shaderEnseigneHolo: the game clamps its opacity (min(1, opacity),
// 06434015:781; the form multiplies by the raw value, which runs up to 3 on other holo materials)
// and masks it by border_edge_map (Bordure). Returns nil when the clamped light is dark. Any
// other shader, or no light, comes back as it is.
func bordureEnseigne(shader uint32, e *Emissif, params ParametresShader, pp postprocessLu) *Emissif {
	if shader != shaderEnseigneHolo || e == nil {
		return e
	}
	c := lecteurConstantes(pp.constantes)
	if oi, oq := e.octets.intensite, e.octets.quantite; oq >= 0 && oi >= 0 && oi+4 <= len(pp.constantes) && oq+4 <= len(pp.constantes) {
		e.Force = c.f(oi) * min(1, c.f(oq))
		if !(e.Force > 0) {
			return nil
		}
	}
	// LOCAL-CHANGE (infinite-theater-3d): the picture's alpha weighs nothing unless the
	// stereoscopic branch is on (a constant block too short to hold the flag reads as off).
	e.ImageRGB = enseigneOctetStereo+4 > len(pp.constantes) || binary.LittleEndian.Uint32(pp.constantes[enseigneOctetStereo:]) == 0
	id, lie := pp.textures[enseigneEmplacementBord]
	if !lie {
		return e
	}
	b := &BordureEmissive{Bitmap: id, Transfo: pp.transfo(enseigneEmplacementBord, c)}
	if enseigneOctetMinValue+4 <= len(pp.constantes) {
		b.Plancher = c.f(enseigneOctetMinValue)
	}
	if o, ok := octetParam(params, nomBorderEdgeIntensity); ok && o >= 0 && o+4 <= len(pp.constantes) {
		b.IntensiteBord = c.f(o)
	}
	e.Bordure = b
	return e
}

// scanlineEcran (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screens family's scanline term
// (01f8ba5a:721-738): scan = base_scanline_map_texture.g x remap_white + remap_black, the bitmap
// on UV2. nil when the material binds no scanline texture (then the engine samples its default
// white picture, green 1: the scan term is remap white plus black, the picture at full weight).
func scanlineEcran(params ParametresShader, pp postprocessLu, c lecteurConstantes) *ScanlineEmissive {
	id, lie := pp.textures[ecranEmplacementScanline]
	if !lie {
		return nil
	}
	s := &ScanlineEmissive{Bitmap: id, Transfo: pp.transfo(ecranEmplacementScanline, c), Blanc: 1}
	if o, ok := octetParam(params, nomBaseScanlinePanning); ok && o+4 <= len(pp.constantes) {
		s.Panning = c.f(o)
	}
	if o, ok := octetParam(params, nomBaseScanlineWhite); ok && o+4 <= len(pp.constantes) {
		s.Blanc = c.f(o)
	}
	if o, ok := octetParam(params, nomBaseScanlineBlack); ok && o+4 <= len(pp.constantes) {
		s.Noir = c.f(o)
	}
	return s
}

// MasqueCanalR, MasqueCanalV, MasqueCanalB (LOCAL-CHANGE (infinite-theater-3d)): RGB channel bits
// of Emissif.CanalMasque selecting the emitting coating zone(s) inside Mask0 or Mask1.
const (
	MasqueCanalR uint8 = 1 << iota
	MasqueCanalV
	MasqueCanalB
)

// emplacementEmissif (LOCAL-CHANGE (infinite-theater-3d)): the self-illumination texture slot of
// a shader, from Ekur's handlers: diffuse_emissive's emissive map (slot 244), illum's color map
// (slot 0, `handle_illum` in ekur_materials basic/self_illum.rs).
var emplacementEmissif = map[uint32]int{0x3c7906af: 244, shaderIllum: 0, shaderEnergie: 68}

// shaderIllum (LOCAL-CHANGE (infinite-theater-3d)): the `illum` shader (GlobalID -79437929),
// Ekur's `handle_illum` (ekur_materials basic/self_illum.rs; process.rs maps -79437929 to it): a
// color map at texture slot 0, its light color at constant +32 (3 f32) and intensity at +44. The
// shader's declared parameters name those two bytes `si_color` (0x687e0d19) and `si_intensity`
// (0x652e3d19). The weapons' light strips and screens are drawn by it (68 materials of the
// weapon library, 303 of the first-person rigs), additive save for 7 opaque ones.
const shaderIllum = 0xfb43df97

// shaderEnergie (LOCAL-CHANGE (infinite-theater-3d)): the energy shader of the Sentinel Beam's
// energy parts (a0955e9e, fifth-person and first-person alike): it declares `emissive_intensity`
// (nomEmissiveIntensity) at +92 and no color constant of its own; its light color is the one-pixel
// tint map bound at texture slot 68 (measured: 0x00002756, pixel (128,128,0) sRGB = the green the
// game shows).
const shaderEnergie = 0xb202b443

// bitmapEmissif rend la texture d'auto-illumination liee du shader, 0 sans elle.
func bitmapEmissif(shader uint32, textures map[int]uint32) uint32 {
	if o, ok := emplacementEmissif[shader]; ok {
		return textures[o]
	}
	return 0
}

// specEmissif : octets des constantes ; quantite < 0 = pas de quantite (force = intensite).
// couleurCarte (LOCAL-CHANGE (infinite-theater-3d)) : la couleur n'est pas dans les constantes,
// elle est dans la carte de teinte liee du shader (couleur blanche, force seule fait la lumiere).
type specEmissif struct {
	couleur, intensite, quantite int
	couleurCarte                 bool
}

var shadersEmissifs = map[uint32]specEmissif{
	// illum_full
	0x779fc911: {couleur: 0, intensite: 12, quantite: -1},
	// diffuse_emissive. LOCAL-CHANGE (infinite-theater-3d, onyx): emissive_intensity is at +236 and
	// emissive_amount at +240 (the shader's $Globals; every pixel program, e.g. shbc 71008707:
	// rgb = min(1, c15.x) x emissive_color x (emissive_map.r x c14.w)); the port had them swapped,
	// which drew an intensity-80 lamp at its amount (0.7).
	0x3c7906af: {couleur: 224, intensite: 236, quantite: 240},
	// illum (LOCAL-CHANGE (infinite-theater-3d), see shaderIllum)
	shaderIllum: {couleur: 32, intensite: 44, quantite: -1},
	// energie (LOCAL-CHANGE (infinite-theater-3d), see shaderEnergie)
	shaderEnergie: {couleur: -1, intensite: 92, quantite: -1, couleurCarte: true},
}

// emissifDuShader : nil si le shader n'emet pas, si ses constantes sont trop courtes, ou si la
// force ou la couleur sont nulles (materiau eteint).
func emissifDuShader(shader uint32, constantes []byte) *Emissif {
	s, ok := shadersEmissifs[shader]
	if !ok {
		return nil
	}
	f := func(o int) (float32, bool) {
		if o < 0 || o+4 > len(constantes) {
			return 0, false
		}
		v := math.Float32frombits(binary.LittleEndian.Uint32(constantes[o:]))
		return v, !math.IsNaN(float64(v)) && !math.IsInf(float64(v), 0)
	}
	var e Emissif
	var allume bool
	if s.couleurCarte { // LOCAL-CHANGE (infinite-theater-3d) : couleur dans la carte de teinte
		e.Couleur = [3]float32{1, 1, 1}
		allume = true
	} else {
		for k := 0; k < 3; k++ {
			c, ok := f(s.couleur + 4*k)
			if !ok || c < 0 {
				return nil
			}
			e.Couleur[k] = c
			allume = allume || c > 0
		}
	}
	force, ok := f(s.intensite)
	if !ok {
		return nil
	}
	if s.quantite >= 0 {
		q, ok := f(s.quantite)
		if !ok {
			return nil
		}
		// The game clamps the diffuse_emissive amount (base_emissive_amount) to [0, 1] before
		// multiplying it in (DXIL %1781 = min(1.0, %362)); only this shader carries an amount, so
		// the clamp applies to it alone.
		force *= min(max(q, 0), 1)
	}
	if !allume || force <= 0 {
		return nil
	}
	e.Force = force
	e.Opacite = 1
	if shader == shaderIllum {
		if op, ok := f(48); ok {
			e.Opacite = min(max(op, 0), 1)
		}
	}
	// LOCAL-CHANGE (infinite-theater-3d, onyx): diffuse_emissive reads its emissive map's red
	// channel only (libtool shader 3c7906af -samples: emissive_map_texture:r in every program).
	e.CanalRouge = shader == 0x3c7906af
	e.octets = cibleEmissive{couleur: s.couleur, intensite: s.intensite, quantite: s.quantite, emplacement: -1}
	if o, ok := emplacementEmissif[shader]; ok {
		e.octets.emplacement = o
	}
	return &e
}

// formeEmissive (LOCAL-CHANGE (infinite-theater-3d)): a family of shaders whose light is read by
// the NAMES of their declared parameters (couches_noms.go explains names and bytes), for shaders
// outside `shadersEmissifs`. `exige`: names the shader must declare for the form to apply (they
// tell the family apart from shaders that share generic names such as `intensity`). The force is
// intensite x quantite (quantite 0: none). `carte`: the name of the texture's sampler entry, the
// type-2 parameter declared just before the texture whose byte is the postprocess slot (the
// texture parameter's own byte is its rank among the textures, not its slot).
type formeEmissive struct {
	exige                        []uint32
	couleur, intensite, quantite uint32
	// teinte (LOCAL-CHANGE (infinite-theater-3d)): a second color constant the light is multiplied
	// by (the surface-color glow's surface_color_tint); 0 for none.
	teinte              uint32
	carte               uint32
	scanBlanc, scanNoir uint32
	image               bool
	// ecran (LOCAL-CHANGE (infinite-theater-3d, onyx)): the amount is a blend weight (Montant),
	// not a multiplier of the force; the picture is on UV2; the scanline term is read.
	ecran bool
	// masqueVert (LOCAL-CHANGE (infinite-theater-3d, onyx), infinite-library 96c132f): the tabletop
	// holo form takes its coverage from the emissive map's green channel and clamps its opacity to
	// [0, 1] (fa3ea30f); the sign form's opacity stays a raw multiplier.
	masqueVert bool
}

// Parameter names (murmur3 of the text, mapvar.LabelHash), resolved by hashing candidate texts;
// unresolved names are given by hash with what they were recognized by.
const (
	nomEmissiveMapTexture     = 0x1548afe9 // emissive_map_texture
	nomEmissiveMap            = 0x880e2a6e // its sampler entry (byte = slot), unresolved
	nomEmissiveColor          = 0xa9fc2fa7 // emissive_color
	nomEmissiveIntensity      = 0x6d4c7dfd // emissive_intensity
	nomEmissiveAmount         = 0xca053981 // emissive_amount
	nomBaseEmissiveIntensity  = 0xbf71c2d3 // base_emissive_intensity
	nomBaseEmissiveAmount     = 0xd4825134 // base_emissive_amount
	nomBaseEmissiveColorTint  = 0xa9924c1d // base_emissive_color_tint
	nomBaseEmissiveMapTexture = 0x93e33388 // base_emissive_map_texture
	nomBaseEmissiveMap        = 0x47412ad0 // its sampler entry, unresolved
	// base_scanline_* (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screens family's scanline
	// term, murmur3 of the $Globals names of its pixel program (01f8ba5a, lines 79-115).
	nomBaseScanlinePanning       = 0x5ce0d46  // base_scanline_panning_speed
	nomBaseScanlineWhite         = 0x3442677a // base_scanline_remap_white
	nomBaseScanlineBlack         = 0xea8fe39f // base_scanline_remap_black
	// base_roughness_* (LOCAL-CHANGE (infinite-theater-3d, onyx)): the screens family's control
	// map red remap (01f8ba5a:198-199); hashes from libtool hash.
	nomBaseRoughnessWhite = 0x139fb671 // base_roughness_white
	nomBaseRoughnessBlack = 0xd693bd34 // base_roughness_black
	nomBaseEmissiveDetailTexture = 0xc8ddb4d2 // base_emissive_detail_map_texture
	nomBaseEmissiveDetailMap     = 0x50863f82 // its sampler entry, unresolved
	nomBaseEmissiveCouleurDetail = 0xf274d4fa // the color right before base_emissive_intensity, unresolved
	nomScanlineMapTexture        = 0xb4383aa2 // scanline_map_texture
	// scanline_remap_* (LOCAL-CHANGE (infinite-theater-3d, onyx), infinite-library 96c132f): the
	// tabletop holo form's remap terms (shdv 8d92ecba, DXIL shbc fa3ea30f); the sign family does
	// not declare them, so they tell the two families apart.
	nomScanlineRemapWhite  = 0xbef55891 // scanline_remap_white
	nomScanlineRemapBlack  = 0xb53f2f2e // scanline_remap_black
	nomParallaxDepth       = 0xbd8353b8 // parallax_depth
	nomColorTint           = 0xc53790d3 // color_tint
	nomIntensity           = 0xd01735ba // intensity
	nomOpacity             = 0x0eb8a077 // opacity
	nomNoiseMapTexture     = 0x287630e5 // noise_map_texture
	nomFresnelColor        = 0x418401b4 // fresnel_color
	nomBaseTint            = 0xd6a12a3d // base_tint
	nomBaseTintIntensity   = 0x82874d19 // base_tint_intensity
	nomDiffuseMapIntensity = 0x294286d0 // diffuse_map_intensity
	nomDiffuseMap          = 0xa0a664ea // diffuse_map_texture's sampler entry, unresolved
	nomSelfIllumMap        = 0xbd0c1c74 // self_illum_map: the texture record, measured on sgh_streets, shader 0x3942d91f (14 materials)
	nomSelfIllumMapSamp    = 0xd3e21fd6 // self_illum_map's sampler entry, measured on sgh_streets, shader 0x3942d91f, slot 64
	nomSelfIllumTint       = 0x7b9317bd // self_illum_tint, measured on sgh_streets, shader 0x3942d91f
	nomSelfIllumIntensity  = 0x68f01478 // self_illum_intensity, measured on sgh_streets, shader 0x3942d91f
	nomSelfillumMap        = 0x9f79e62f // selfillum_map: LabelHash match, measured on sgh_streets, shader 0x6e92ea13
	nomSelfillumMapSamp    = 0x8b08694b // selfillum_map's sampler entry (octet 32), measured on sgh_streets, shader 0x6e92ea13
	nomSiColor             = 0x687e0d19 // si_color, measured on sgh_streets, shader 0x6e92ea13
	nomSiIntensity         = 0x652e3d19 // si_intensity, measured on sgh_streets, shader 0x6e92ea13
	// The surface-color glow family (LOCAL-CHANGE (infinite-theater-3d)): shader c1505561, the
	// Inferno Bandit's lava (material 42b09267). Hashes from libtool hash; the sampler entry is the
	// type-2 record declared right before surface_color_map_texture (libtool tag c1505561, record
	// [8], register offset 0x14 = slot 20).
	nomSiColorTint            = 0x5821ce99 // si_color_tint
	nomSiAmount               = 0xacfc2163 // si_amount
	nomSurfaceColorTint       = 0xf6746e7b // surface_color_tint
	nomSurfaceColorMapTexture = 0x9d92f94d // surface_color_map_texture
	nomSurfaceColorMapSamp    = 0xca775400 // its sampler entry, unresolved
)

// formesEmissives (LOCAL-CHANGE (infinite-theater-3d)): measured on Streets (sgh_streets), a night
// map whose signs, screens, neon and hologram were drawn unlit or as glass.
var formesEmissives = []formeEmissive{
	// Screens and lit panels (170fd0e8): a picture lit by base_emissive_color_tint.
	{exige: []uint32{nomBaseEmissiveMapTexture}, couleur: nomBaseEmissiveColorTint, intensite: nomBaseEmissiveIntensity,
		quantite: nomBaseEmissiveAmount, carte: nomBaseEmissiveMap, image: true, ecran: true},
	// Neon tubes and light strips (14f680a0, fa04e237, 25a877f0): the light color sits where
	// diffuse_emissive keeps its own (+224, before the intensity at +236), masked by the detail map
	// (the same tube mask ec18d5b4 that diffuse_emissive's neon binds as its emissive map).
	{exige: []uint32{nomBaseEmissiveDetailTexture}, couleur: nomBaseEmissiveCouleurDetail, intensite: nomBaseEmissiveIntensity,
		quantite: nomBaseEmissiveAmount, carte: nomBaseEmissiveDetailMap},
	// Tabletop/console holo overlays (8d92ecba, alpha_blend; infinite-library 96c132f): DXIL
	// shbc fa3ea30f samples the emissive map's green channel for the coverage (masqueVert) and
	// outputs rgb = color_tint x intensity x opacity (clamped) x scanline remap, with zero
	// diffuse/specular/environment lighting. It requires the scanline remap names the sign family
	// does not declare, so it is tried before the sign form.
	{exige: []uint32{nomScanlineMapTexture, nomParallaxDepth, nomScanlineRemapWhite}, couleur: nomColorTint, intensite: nomIntensity,
		quantite: nomOpacity, carte: nomEmissiveMap, scanBlanc: nomScanlineRemapWhite, scanNoir: nomScanlineRemapBlack,
		image: true, masqueVert: true},
	// Holographic signs and billboards (6eb5a1b6, 67a9c589, additive or maximum blend): the
	// picture times color_tint, intensity and opacity (a multiplier: values up to 3 occur). Its
	// scanlines, parallax echo and panning are not read.
	{exige: []uint32{nomScanlineMapTexture, nomParallaxDepth}, couleur: nomColorTint, intensite: nomIntensity,
		quantite: nomOpacity, carte: nomEmissiveMap, image: true},
	// Hologram projectors (0dfb07c3, a5b19db2, additive): the emblem (diffuse map) times base_tint,
	// base_tint_intensity and diffuse_map_intensity. Its noise, fresnel and scanlines are not read.
	{exige: []uint32{nomNoiseMapTexture, nomFresnelColor}, couleur: nomBaseTint, intensite: nomBaseTintIntensity,
		quantite: nomDiffuseMapIntensity, carte: nomDiffuseMap, image: true},
	// The emissive_* block (diffuse_emissive's, also in surface shaders such as 18d8a691): a
	// colored light masked by its emissive map. Last: the signs declare emissive_map_texture too.
	{exige: []uint32{nomEmissiveMapTexture}, couleur: nomEmissiveColor, intensite: nomEmissiveIntensity,
		quantite: nomEmissiveAmount, carte: nomEmissiveMap},
	// Self-illumination (0x3942d91f, "color + self-illumination", 14 materials on sgh_streets):
	// the picture (self_illum_map.r) times self_illum_tint and self_illum_intensity, additive with
	// no amount (the intensity alone drives the light). The mask is the self_illum_map bound at its
	// measured sampler entry (slot 64). Last: the family declares none of the other forms'
	// required names. (0x6e92ea13 declares si_color / si_intensity, not the self_illum_* names;
	// it has its own entry below.)
	{exige: []uint32{nomSelfIllumMap, nomSelfIllumIntensity}, couleur: nomSelfIllumTint, intensite: nomSelfIllumIntensity,
		carte: nomSelfIllumMapSamp},
	// Self-illumination, si family (0x6e92ea13, 18 materials on sgh_streets): selfillum_map.rgb
	// times si_color and si_intensity, additive with no amount. The game also multiplies by
	// surface_color_map.a, which this entry does not apply (one mask only). The mask is the
	// selfillum_map bound at its measured sampler entry (octet 32). The `illum` shader
	// (shaderIllum) uses the same si_color / si_intensity names but is matched by shader id in
	// shadersEmissifs first, so it never reaches here (materiaux.go).
	{exige: []uint32{nomSelfillumMap, nomSiIntensity}, couleur: nomSiColor, intensite: nomSiIntensity,
		carte: nomSelfillumMapSamp},
	// Surface-color glow (c1505561, the Inferno Bandit's lava 42b09267). Pixel program 098691ef
	// (libtool dxil listing, lines 658-664, 731-740, 2773-2793): with a = surface_color_map.a,
	// E = si_color_tint x surface_color_tint x surface_color_map.rgb x si_intensity x a and
	// m = min(1, si_amount), out = lit (1 - a) + m (lit a + E). The light is m x E: the color map
	// itself, masked by its alpha (an opaque emitter's imageCouleur writes RGB x alpha, glb_couches.go),
	// times both tints. The lit term's (1 - a + m a) dimming is not applied.
	{exige: []uint32{nomSiColorTint, nomSiAmount, nomSurfaceColorMapTexture}, couleur: nomSiColorTint,
		teinte: nomSurfaceColorTint, intensite: nomSiIntensity, quantite: nomSiAmount, carte: nomSurfaceColorMapSamp},
}

// emissifParNoms (LOCAL-CHANGE (infinite-theater-3d)): the light of a shader outside
// `shadersEmissifs`, by the first form of formesEmissives its declared parameters match; nil when
// none matches, when its constants are too short, or when it is dark.
func emissifParNoms(params ParametresShader, pp postprocessLu) *Emissif {
	for _, f := range formesEmissives {
		if !declareTous(params, f.exige) {
			continue
		}
		oc, ok1 := octetParam(params, f.couleur)
		oi, ok2 := octetParam(params, f.intensite)
		if !ok1 || !ok2 {
			continue // another family sharing the required names (signs declare emissive_map_texture)
		}
		if oc+12 > len(pp.constantes) || oi+4 > len(pp.constantes) {
			return nil
		}
		c := lecteurConstantes(pp.constantes)
		var e Emissif
		allume := false
		ot, teinte := octetParam(params, f.teinte)
		teinte = teinte && ot+12 <= len(pp.constantes)
		for k := range 3 {
			e.Couleur[k] = max(c.f(oc+4*k), 0)
			if teinte {
				e.Couleur[k] *= max(c.f(ot+4*k), 0)
			}
			allume = allume || e.Couleur[k] > 0
		}
		e.Force = c.f(oi)
		e.Opacite = 1
		e.octets = cibleEmissive{couleur: oc, intensite: oi, quantite: -1, emplacement: -1}
		if o, ok := octetParam(params, f.quantite); ok && o+4 <= len(pp.constantes) {
			q := c.f(o)
			if f.ecran {
				// The screens family's base_emissive_amount is a BLEND weight, clamped to [0, 1],
				// not a multiplier of the force (01f8ba5a:2140-2162: lerp(lit, lit + E, amount)).
				e.Montant = min(max(q, 0), 1)
			} else {
				// The game clamps the base emissive amount to [0, 1] before multiplying it in (the
				// diffuse_emissive family; DXIL %1781 = min(1.0, %362)). The holo sign's opacity
				// and the other forms' multipliers are left raw; the tabletop holo form clamps its
				// opacity too (fa3ea30f: saturate(opacity * mask)) and keeps it in Opacite for the
				// viewer's coverage alpha.
				// The surface-color glow takes min(1, si_amount) too (098691ef:2784).
				if f.quantite == nomBaseEmissiveAmount || f.quantite == nomSiAmount || f.masqueVert {
					q = min(max(q, 0), 1)
					if f.masqueVert {
						e.Opacite = q
					}
				}
				e.Force *= q
			}
			e.octets.quantite = o
		}
		if f.scanBlanc != 0 {
			// The tabletop holo form's scanline term (fa3ea30f): scan = remap white + remap
			// black, floored at zero.
			if ow, okW := octetParam(params, f.scanBlanc); okW && ow+4 <= len(pp.constantes) {
				scan := c.f(ow)
				if ob, okB := octetParam(params, f.scanNoir); okB && ob+4 <= len(pp.constantes) {
					scan += c.f(ob)
				}
				e.Force *= max(scan, 0)
			}
		}
		if !allume || !(e.Force > 0) {
			return nil
		}
		if o, ok := octetParam(params, f.carte); ok {
			if id, lie := pp.textures[o]; lie {
				e.octets.emplacement = o
				e.Bitmap = id
				t := pp.transfo(o, c)
				e.Transfo = &t
			}
		}
		e.Image = f.image
		e.MasqueVert = f.masqueVert
		if f.ecran {
			// The screens family (shader 170fd0e8): the picture is on the mesh's third UV set
			// (UV2, 01f8ba5a:703-710) and carries the scanline term.
			e.Ecran = true
			e.JeuBitmap = jeuUVNiveau
			e.Scanline = scanlineEcran(params, pp, c)
			e.Controle = controleEcran(params, pp, c)
		}
		return &e
	}
	return nil
}

// declareTous: the shader declares every name of `noms` (and at least one parameter).
func declareTous(params ParametresShader, noms []uint32) bool {
	if len(params) == 0 {
		return false
	}
	for _, n := range noms {
		if _, ok := params[n]; !ok {
			return false
		}
	}
	return true
}

// Pochoir : couleur RVB lineaire et opacite d'un decalque pochoir.
type Pochoir struct {
	Couleur [3]float32 `json:"couleur"`
	Opacite float32    `json:"opacite"`
}

// teinteDecalDuShader (LOCAL-CHANGE (infinite-theater-3d, onyx)) reads `decal_tint_color`
// (0x1c9d6a2a, a color, linear RGB) from any shader that declares it, nil otherwise. The decal
// shaders that declare it write tint x color_map.rgb (Library decal-alpha-dxil.md, CONFIRMED from
// DXIL on 7c525e14 and 3b180e22; the pochoir shader's own reading is pochoirDuShader).
func teinteDecalDuShader(params ParametresShader, constantes []byte) *[3]float32 {
	const nomTeinteDecal = 0x1c9d6a2a // decal_tint_color
	o, ok := params[nomTeinteDecal]
	if !ok || o < 0 || o+12 > len(constantes) {
		return nil
	}
	c := lecteurConstantes(constantes).rgb(o)
	return &c
}

// pochoirDuShader lit les constantes declarees du shader de decalque pochoir.
func pochoirDuShader(shader uint32, params ParametresShader, constantes []byte) *Pochoir {
	const shaderPochoir = 0xc0b84a6a
	const nomCouleurPochoir = 0x9d5cd716 // Nom non resolu, couleur reconnue aux valeurs.
	const nomOpacitePochoir = 0xb4d4ff02 // decal_opacity
	if shader != shaderPochoir {
		return nil
	}
	o, ok := params[nomCouleurPochoir]
	if !ok || o < 0 || o+12 > len(constantes) {
		return nil
	}
	c := lecteurConstantes(constantes)
	p := &Pochoir{Couleur: c.rgb(o), Opacite: 1}
	if o, ok := params[nomOpacitePochoir]; ok && o >= 0 && o+4 <= len(constantes) {
		p.Opacite = min(max(c.f(o), 0), 1)
	}
	return p
}
