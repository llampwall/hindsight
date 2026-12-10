// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, 2026-11-30.

// Package himap — ciel_objet.go: the scenario's sky object, the painted dome a map draws as its
// sky (infinite-library docs/research/sky-radiance.md, "Live Fire's sky is an object").
//
// SOURCE. The scenario (`levl`) names its sky in the skies block, root +0x7F0 (the field after the
// structures block +0x7AC), one record of 0xA4 bytes per sky: the sky object's tag reference at
// +0x00, a u16 name at +0x1C, the sky name (StringID) at +0x20 and the active flags at +0x24.
// CONFIRMED on Live Fire (Library TestZZSkyObject): one record, `scen 0xe64f24b8`
// (common-rtx-new), name 104, sky name 0x3aaa0635, flags 0. The object leads to its `mode` through
// its `hlmt` (modeDuObjet), a dome about 4.7 km across: one mesh of 601 vertices, 1020 triangles,
// three parts, each drawn with the material of its rank in the mode's material list.
//
// THE SHADERS. Live Fire's three dome materials use two shaders whose $Globals layouts were read
// from their DXIL (sky-radiance.md section 3, CONFIRMED there and against the materials' constant
// buffers, which are laid out as the $Globals). The material's constants are read here at those
// byte offsets, by shader ID, like the cutout and emission tables (decoupe.go, emissif.go):
//
//	c0146c52 (blend 3, forward 2b96e8f0): the emissive panorama 0x1ab64509 and the cloud cards
//	         0x5e78b99a. L = (emissive_color x E(uv) + base) x emissive_intensity + lit x base,
//	         base = color_map_intensity x color_map_tint x C(uv),
//	         lit = (sky_color_pos_z + pvSkyTint) x sky_intensity + primary_sun_color x
//	         pvSunIntensity + static_tint x static_tint_intensity,
//	         alpha = lerp(v, texA x v, vertex_alpha_multiplicative) x depthFade x transparency.
//	35556bd9 (opaque, G-buffer edd7a6b5): the base gradient 0x72db3b40.
//	         L = color_map_intensity x color_map_tint x C(uv) x lit (the same bracket).
//
// The Forge canvas dome `scen 0xed4c515b` (fo10_deadland, fo13_frost: Outlook) and its siblings
// 0x59555d53 and 0xc02b1ef4 use three more shaders (Library sky-radiance.md section 6, formulas
// CONFIRMED from the listings; the forward program by template position, INFERRED as on Live Fire):
//
//	447c2d42 (forward adf543f9): c0146c52's formula, its sky bracket 16 bytes earlier, plus a uv
//	         offset map: uv' = uv0 + uv_offset_intensity x D((uv0 + speed) x T + offset).rg.
//	f5009b1f (forward d8861251): the same without transparency; alpha and the emissive term are
//	         also times cbPerView NebulaIntensity (pvDwsVista), whose runtime value is not read
//	         yet: the viewer leaves this layer out.
//	25774c59 (forward 68942a0a): unlit, L = C x albedo_tint x diffuse_intensity + C.a x S x
//	         si_color x si_intensity, uv scrolled by pvTime.TimeProceduralAnimation x scroll_rate,
//	         alpha = C.a; the meter gets pvExposure x lumH(L x lightingIntensityMultiplier).
//
// A texture coordinate is (mesh uv0) x transform.xy + transform.zw (the distortion term, a few
// thousandths of a unit, is published as constants and not applied). A texture is read only when
// its term is not zero: the panorama's color map has intensity 0 (only its emissive map counts),
// the cloud cards' emissive color is 0 (only their color map counts).
//
// Every other shader goes out with its geometry, shader and blend only (no constants, no
// textures): its layout is not decoded.
package himap

import (
	"context"
	"errors"
	"fmt"
	"image"
	"log/slog"
	"math"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/bitmapdecode"
)

// The levl skies block (header).
const (
	levlChampCiels     = 0x7F0
	levlStrideCiel     = 0xA4
	levlCielOffObjet   = 0x00
	levlCielOffNom     = 0x1C
	levlCielOffNomCiel = 0x20
	levlCielOffActif   = 0x24
)

// CielNiveau is one record of the scenario's skies block.
type CielNiveau struct {
	// Objet: the sky object's GlobalID (a `scen` on Live Fire); 0 for an empty reference.
	Objet   uint32
	Nom     uint16
	NomCiel uint32
	Actif   uint32
}

// cielsDuBloc reads n records of the skies block's bytes; a short block yields what fits.
func cielsDuBloc(bloc []byte, n int) []CielNiveau {
	out := make([]CielNiveau, 0, n)
	for k := 0; k < n && (k+1)*levlStrideCiel <= len(bloc); k++ {
		o := k * levlStrideCiel
		out = append(out, CielNiveau{
			Objet:   idReference(bloc, o+levlCielOffObjet),
			Nom:     u16(bloc, o+levlCielOffNom),
			NomCiel: uint32(u32(bloc, o+levlCielOffNomCiel)),
			Actif:   uint32(u32(bloc, o+levlCielOffActif)),
		})
	}
	return out
}

// LitCielsNiveau reads the skies block of a native map's `pc` scenario.
func LitCielsNiveau(cheminModuleCarte string) ([]CielNiveau, error) {
	m, err := himodule.Open(cheminModuleCarte)
	if err != nil {
		return nil, err
	}
	defer func() { _ = m.Close() }()
	levls := m.Files(groupeScenario)
	if len(levls) != 1 {
		return nil, fmt.Errorf("himap: %d %s tags in %s (1 expected)", len(levls), groupeScenario, cheminModuleCarte)
	}
	ti, err := tagDeEntree(m, levls[0])
	if err != nil {
		return nil, fmt.Errorf("himap: %s: %w", groupeScenario, err)
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return nil, err
	}
	rabs, rtaille := ti.blockAbs(racine)
	if levlChampCiels+compteTagBlock+4 > rtaille {
		return nil, fmt.Errorf("himap: %s: root block of %#x bytes, no skies block", groupeScenario, rtaille)
	}
	n := u32(ti.tag, rabs+levlChampCiels+compteTagBlock)
	cible := ti.subBlockTarget(racine, levlChampCiels)
	if n <= 0 || cible < 0 {
		return nil, nil
	}
	abs, taille := ti.blockAbs(cible)
	if taille != n*levlStrideCiel || abs < 0 || abs+taille > len(ti.tag) {
		return nil, fmt.Errorf("himap: %s: %d skies over %#x bytes, %#x bytes expected each", groupeScenario, n, taille, levlStrideCiel)
	}
	return cielsDuBloc(ti.tag[abs:abs+taille], n), nil
}

// The decoded dome shaders.
const (
	shaderCielForward  = 0xc0146c52 // panorama and cloud cards (Live Fire)
	shaderCielBase     = 0x35556bd9 // opaque base gradient (Live Fire)
	shaderCielDecale   = 0x447c2d42 // forward, with a uv offset map (Forge canvases)
	shaderCielNebuleux = 0xf5009b1f // forward, times NebulaIntensity (Forge canvases)
	shaderCielSurface  = 0x25774c59 // unlit color plus self-illumination (Forge canvases)
	// Streets' dome (scen 652e6227): 25774c59's layout and formula (forward c5362d5d, edb82cd3,
	// CONFIRMED from the listings) plus alpha = lerp(v, C.a x v, vertex_alpha_multiplicative) at
	// 104; a9122e06 also fades by depth (DepthFadeRange 108, DepthFadeInvert 112).
	shaderCielSurfaceAlpha = 0x4bd132c5
	shaderCielSurfaceFondu = 0xa9122e06
	// Aquarius' dome (scen 3c77a643, material f7ba1d1f, opaque; G-buffer 90b36341, CONFIRMED from
	// the listing): 35556bd9's A = color_map_intensity x tint x C(uv') x lit on 447c2d42's uv', and
	// L = (emissive_color x E(uv') + A) x emissive_intensity + A; out1 = pvExposure x lumH(L).
	shaderCielBaseDecale = 0x52c377d3
	// Vacancy's skies[0] dome (scen 7d3efa01, material 786ef92a): 25774c59's layout and formula
	// (forward 23962bd6, CONFIRMED from the listing), alpha C.a x the depth fade (DepthFadeRange 104).
	shaderCielSurfaceFondu2 = 0x6adb9117
)

// dispositionCiel: the $Globals byte offsets of one dome shader (-1: not declared). The texture
// slots are the byte offsets of the maps' textureIndex in the $Globals, which the materials'
// postprocess texture emplacements follow (TestZZSkyDomeMats on Live Fire: 12 and 64).
type dispositionCiel struct {
	teinte, transfo, intensite                                    int
	couleurEmissive, transfoEmissive, intensiteEmissive           int
	transparence, fonduProfondeur, alphaSommet                    int
	distorsion, soleil, cielZ, intensiteCiel, statique, statiqueI int
	slotCouleur, slotEmissif                                      int
	// The uv offset map (447c2d42, f5009b1f): transform, speed (x, y) then intensity, slot.
	transfoDecalage, decalage, slotDecalage int
	// The unlit shader (25774c59): scroll rate (u, v) and lightingIntensityMultiplier.
	defilement, multiplicateurLumiere int
}

// dispositionsCiel (sky-radiance.md section 3: 35556bd9 regs 0, 2, 3.x, 8, 9, 10, 11; c0146c52 the
// same shifted by depth_fade_range and vertex_alpha_multiplicative, emissive at 52/80/96; section
// 6 for the three canvas shaders, each offset CONFIRMED by `libtool shader <id> -stage pixel -head`).
var dispositionsCiel = map[uint32]dispositionCiel{
	shaderCielForward: {
		teinte: 0, transfo: 32, intensite: 48,
		couleurEmissive: 52, transfoEmissive: 80, intensiteEmissive: 96,
		transparence: 100, fonduProfondeur: 104, alphaSommet: 208,
		distorsion: 144, soleil: 160, cielZ: 176, intensiteCiel: 188, statique: 192, statiqueI: 204,
		slotCouleur: 12, slotEmissif: 64,
		transfoDecalage: -1, decalage: -1, slotDecalage: -1, defilement: -1, multiplicateurLumiere: -1,
	},
	shaderCielBase: {
		teinte: 0, transfo: 32, intensite: 48,
		couleurEmissive: -1, transfoEmissive: -1, intensiteEmissive: -1,
		transparence: -1, fonduProfondeur: -1, alphaSommet: -1,
		distorsion: 128, soleil: 144, cielZ: 160, intensiteCiel: 172, statique: 176, statiqueI: 188,
		slotCouleur: 12, slotEmissif: -1,
		transfoDecalage: -1, decalage: -1, slotDecalage: -1, defilement: -1, multiplicateurLumiere: -1,
	},
	shaderCielDecale: {
		teinte: 0, transfo: 32, intensite: 48,
		couleurEmissive: 52, transfoEmissive: 80, intensiteEmissive: 96,
		transparence: 100, fonduProfondeur: -1, alphaSommet: -1,
		distorsion: -1, soleil: 144, cielZ: 160, intensiteCiel: 172, statique: 176, statiqueI: 188,
		slotCouleur: 12, slotEmissif: 64,
		transfoDecalage: 112, decalage: 128, slotDecalage: 104, defilement: -1, multiplicateurLumiere: -1,
	},
	shaderCielNebuleux: {
		teinte: 0, transfo: 32, intensite: 48,
		couleurEmissive: 52, transfoEmissive: 80, intensiteEmissive: 96,
		transparence: -1, fonduProfondeur: -1, alphaSommet: -1,
		distorsion: -1, soleil: 144, cielZ: 160, intensiteCiel: 172, statique: 176, statiqueI: 188,
		slotCouleur: 12, slotEmissif: 64,
		transfoDecalage: 112, decalage: 128, slotDecalage: 100, defilement: -1, multiplicateurLumiere: -1,
	},
	// 25774c59: surface_color_map (index 0, transform 16), albedo_tint 32, diffuse_intensity 44,
	// lightingIntensityMultiplier 48, selfillum_map (index 52, transform 64), si_color 80,
	// si_intensity 92, scroll_rate_u/_v 96/100. Its self-illumination goes in the emissive fields.
	shaderCielSurface: {
		teinte: 32, transfo: 16, intensite: 44,
		couleurEmissive: 80, transfoEmissive: 64, intensiteEmissive: 92,
		transparence: -1, fonduProfondeur: -1, alphaSommet: -1,
		distorsion: -1, soleil: -1, cielZ: -1, intensiteCiel: -1, statique: -1, statiqueI: -1,
		slotCouleur: 0, slotEmissif: 52,
		transfoDecalage: -1, decalage: -1, slotDecalage: -1, defilement: 96, multiplicateurLumiere: 48,
	},
	// 4bd132c5, a9122e06: 25774c59's offsets (`libtool shader <id> -stage pixel -head`, CONFIRMED)
	// plus vertex_alpha_multiplicative 104; a9122e06's DepthFadeRange 108.
	shaderCielSurfaceAlpha: {
		teinte: 32, transfo: 16, intensite: 44,
		couleurEmissive: 80, transfoEmissive: 64, intensiteEmissive: 92,
		transparence: -1, fonduProfondeur: -1, alphaSommet: 104,
		distorsion: -1, soleil: -1, cielZ: -1, intensiteCiel: -1, statique: -1, statiqueI: -1,
		slotCouleur: 0, slotEmissif: 52,
		transfoDecalage: -1, decalage: -1, slotDecalage: -1, defilement: 96, multiplicateurLumiere: 48,
	},
	// 52c377d3 (`libtool shader 52c377d3 -stage pixel -head`, CONFIRMED): 447c2d42's offsets
	// without depth fade; its transparency (100) is declared and not read by 90b36341.
	shaderCielBaseDecale: {
		teinte: 0, transfo: 32, intensite: 48,
		couleurEmissive: 52, transfoEmissive: 80, intensiteEmissive: 96,
		transparence: 100, fonduProfondeur: -1, alphaSommet: -1,
		distorsion: -1, soleil: 144, cielZ: 160, intensiteCiel: 172, statique: 176, statiqueI: 188,
		slotCouleur: 12, slotEmissif: 64,
		transfoDecalage: 112, decalage: 128, slotDecalage: 104, defilement: -1, multiplicateurLumiere: -1,
	},
	shaderCielSurfaceFondu2: {
		teinte: 32, transfo: 16, intensite: 44,
		couleurEmissive: 80, transfoEmissive: 64, intensiteEmissive: 92,
		transparence: -1, fonduProfondeur: 104, alphaSommet: -1,
		distorsion: -1, soleil: -1, cielZ: -1, intensiteCiel: -1, statique: -1, statiqueI: -1,
		slotCouleur: 0, slotEmissif: 52,
		transfoDecalage: -1, decalage: -1, slotDecalage: -1, defilement: 96, multiplicateurLumiere: 48,
	},
	shaderCielSurfaceFondu: {
		teinte: 32, transfo: 16, intensite: 44,
		couleurEmissive: 80, transfoEmissive: 64, intensiteEmissive: 92,
		transparence: -1, fonduProfondeur: 108, alphaSommet: 104,
		distorsion: -1, soleil: -1, cielZ: -1, intensiteCiel: -1, statique: -1, statiqueI: -1,
		slotCouleur: 0, slotEmissif: 52,
		transfoDecalage: -1, decalage: -1, slotDecalage: -1, defilement: 96, multiplicateurLumiere: 48,
	},
}

// ConstantesCiel are a dome material's constants, in the shader's terms (the unlit shader's
// names in parentheses). Emissif is false for a shader without the emissive layer (its emissive
// fields are then zero). Transparence is 1, FonduProfondeur and AlphaSommet 0 where the shader
// declares none. The sky bracket is zero for the unlit shader, which has none.
type ConstantesCiel struct {
	TeinteCouleur           [3]float32 // color_map_tint (albedo_tint)
	TransfoCouleur          Transfo    // color_map transform: uv x scale + offset
	IntensiteCouleur        float32    // color_map_intensity (diffuse_intensity)
	Emissif                 bool
	CouleurEmissive         [3]float32 // emissive_color (si_color)
	TransfoEmissive         Transfo    // emissive_map transform (selfillum_map)
	IntensiteEmissive       float32    // emissive_intensity (si_intensity)
	Transparence            float32    // transparency
	FonduProfondeur         float32    // depth_fade_range
	AlphaSommet             float32    // vertex_alpha_multiplicative
	Distorsion              [3]float32 // distortion offset (x, y) and strength (z)
	CouleurSoleil           [3]float32 // primary_sun_color
	CouleurCielZ            [3]float32 // sky_color_pos_z
	IntensiteCiel           float32    // sky_intensity
	TeinteStatique          [3]float32 // static_tint
	IntensiteTeinteStatique float32    // static_tint_intensity
	// Decale: the shader has a uv offset map (its transform, speed x/y and intensity).
	Decale            bool
	TransfoDecalage   Transfo
	VitesseDecalage   [2]float32
	IntensiteDecalage float32
	// Surface: the unlit shader (scroll rate u/v, lightingIntensityMultiplier).
	Surface               bool
	Defilement            [2]float32
	MultiplicateurLumiere float32
}

// constantesCiel reads a dome material's constants by its shader's layout; ok=false for a shader
// outside dispositionsCiel.
func constantesCiel(shader uint32, constantes []byte) (ConstantesCiel, bool) {
	d, ok := dispositionsCiel[shader]
	if !ok {
		return ConstantesCiel{}, false
	}
	c := lecteurConstantes(constantes)
	f := func(o int) float32 {
		if o < 0 {
			return 0
		}
		return c.f(o)
	}
	v3 := func(o int) [3]float32 {
		if o < 0 {
			return [3]float32{}
		}
		return [3]float32{c.f(o), c.f(o + 4), c.f(o + 8)}
	}
	out := ConstantesCiel{
		TeinteCouleur:           v3(d.teinte),
		TransfoCouleur:          c.transfo(d.transfo),
		IntensiteCouleur:        f(d.intensite),
		Transparence:            1,
		Distorsion:              v3(d.distorsion),
		CouleurSoleil:           v3(d.soleil),
		CouleurCielZ:            v3(d.cielZ),
		IntensiteCiel:           f(d.intensiteCiel),
		TeinteStatique:          v3(d.statique),
		IntensiteTeinteStatique: f(d.statiqueI),
		FonduProfondeur:         f(d.fonduProfondeur),
		AlphaSommet:             f(d.alphaSommet),
	}
	if d.couleurEmissive >= 0 {
		out.Emissif = true
		out.CouleurEmissive = v3(d.couleurEmissive)
		out.TransfoEmissive = c.transfo(d.transfoEmissive)
		out.IntensiteEmissive = f(d.intensiteEmissive)
	}
	if d.transparence >= 0 {
		out.Transparence = c.f(d.transparence)
	}
	if d.decalage >= 0 {
		out.Decale = true
		out.TransfoDecalage = c.transfo(d.transfoDecalage)
		out.VitesseDecalage = [2]float32{c.f(d.decalage), c.f(d.decalage + 4)}
		out.IntensiteDecalage = c.f(d.decalage + 8)
	}
	if d.defilement >= 0 {
		out.Surface = true
		out.Defilement = [2]float32{c.f(d.defilement), c.f(d.defilement + 4)}
		out.MultiplicateurLumiere = c.f(d.multiplicateurLumiere)
	}
	return out, true
}

// couleurUtile: the color map's term is not zero (intensity and tint).
func (k ConstantesCiel) couleurUtile() bool {
	return k.IntensiteCouleur != 0 && (k.TeinteCouleur[0] != 0 || k.TeinteCouleur[1] != 0 || k.TeinteCouleur[2] != 0)
}

// emissifUtile: the emissive map's term is not zero (color and intensity).
func (k ConstantesCiel) emissifUtile() bool {
	return k.Emissif && k.IntensiteEmissive != 0 &&
		(k.CouleurEmissive[0] != 0 || k.CouleurEmissive[1] != 0 || k.CouleurEmissive[2] != 0)
}

// PartCiel is one part of the dome: the triangles one material draws.
type PartCiel struct {
	Materiau uint32
	Shader   uint32
	// Melange: the material's blend mode byte (0 opaque, 3 alpha blend on Live Fire's dome);
	// melangeInconnuBrut (-1) when the material has no readable postprocess block.
	Melange int
	// Indices: three per triangle, into CielObjet.Sommets.
	Indices []uint32
	// Constantes: nil for a shader outside dispositionsCiel.
	Constantes *ConstantesCiel
	// CarteCouleur, CarteEmissive: the bitmaps of the color and emissive maps whose terms count
	// (CielObjet.Textures), 0 for none.
	CarteCouleur, CarteEmissive uint32
	// CarteDecalage: the uv offset map's bitmap (447c2d42, f5009b1f) when its intensity is not zero.
	CarteDecalage uint32
}

// TextureCiel is one dome texture: an HDR one (BC6H) as linear RGB9E5 levels, any other as a
// decoded image.
type TextureCiel struct {
	Bitmap uint32
	// HDR (BC6H): Largeur x Hauteur at level 0, Niveaux levels down to 1x1, packed RGB9E5 (rgb9e5.go).
	HDR             bool
	Largeur         int
	Hauteur         int
	Niveaux         int
	RGB9E5          []byte
	Max             float64
	Image           *image.NRGBA
	SRGB, Monocanal bool
}

// CielObjet is the scenario's sky object, in its own frame (Halo axes, Z up, the mode's units).
type CielObjet struct {
	// Objet: the sky object's GlobalID.
	Objet uint32
	// Sommets: x, y, z per vertex; UV: u, v of set 0 per vertex (0, 0 when the mesh has none).
	Sommets []float32
	UV      []float32
	Parts   []PartCiel
	// Textures: by bitmap GlobalID.
	Textures map[uint32]*TextureCiel
}

// cielCote returns the largest side a dome texture is read at: four times the layer cap of the
// build (2048 standard, 4096 high; Live Fire's panorama is 4096 x 2048 in the game).
func cielCote(caps TextureCaps) int { return 4 * caps.Couche }

// levlLumiereOffCiel: the structure lighting info variant's `sky reference` (u16), an index into
// the skies block (Z-15 levl.xml, `libtool tag <levl> -grep "sky reference"`): 0 on every
// structure of Streets, Aquarius and fo13_frost (one sky each), 1 on both of fo09_academy's
// (Vacancy, skies 7d3efa01 then the canvas 9551b52d). CONFIRMED field; that the renderer draws
// the sky it names is INFERRED from the name and those values (its reader is not traced).
const levlLumiereOffCiel = 0x78

// LitReferencesCiel reads the sky reference of each structure's first lighting variant, in
// structure order (structures without a variant are skipped).
func LitReferencesCiel(cheminModuleCarte string) ([]int, error) {
	m, err := himodule.Open(cheminModuleCarte)
	if err != nil {
		return nil, err
	}
	defer func() { _ = m.Close() }()
	levls := m.Files(groupeScenario)
	if len(levls) != 1 {
		return nil, fmt.Errorf("himap: %d %s tags in %s (1 expected)", len(levls), groupeScenario, cheminModuleCarte)
	}
	ti, err := tagDeEntree(m, levls[0])
	if err != nil {
		return nil, fmt.Errorf("himap: %s: %w", groupeScenario, err)
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return nil, err
	}
	rabs, _ := ti.blockAbs(racine)
	n := u32(ti.tag, rabs+levlChampStructures+compteTagBlock)
	cible := ti.subBlockTarget(racine, levlChampStructures)
	if n <= 0 || cible < 0 {
		return nil, nil
	}
	abs, _ := ti.blockAbs(cible)
	var out []int
	for k := 0; k < n; k++ {
		o := abs + k*levlStrideStructure
		if u32(ti.tag, o+levlStructureChampLum+compteTagBlock) == 0 {
			continue
		}
		l := ti.subBlockTarget(cible, k*levlStrideStructure+levlStructureChampLum)
		if l < 0 {
			continue
		}
		labs, ltaille := ti.blockAbs(l)
		if ltaille < levlStrideLumiere || labs+levlLumiereOffCiel+2 > len(ti.tag) {
			continue
		}
		out = append(out, int(u16(ti.tag, labs+levlLumiereOffCiel)))
	}
	return out, nil
}

// ordreCiels: the skies to try, those the structures reference first (in structure order), then
// the rest in block order.
func ordreCiels(ciels []CielNiveau, refs []int) []CielNiveau {
	vu := make([]bool, len(ciels))
	out := make([]CielNiveau, 0, len(ciels))
	for _, r := range refs {
		if r >= 0 && r < len(ciels) && !vu[r] {
			vu[r] = true
			out = append(out, ciels[r])
		}
	}
	for i, c := range ciels {
		if !vu[i] {
			out = append(out, c)
		}
	}
	return out
}

// collecteCielObjet reads the sky the map's structures reference (ordreCiels), else the first the
// scenario names, that resolves to a model; nil (logged) when there is none or it cannot be read.
// `idx` is the world index (GeometrySearchPathMonde): it carries the object, its `hlmt` and
// `mode`, the materials and the bitmaps.
func collecteCielObjet(ctx context.Context, idx *ModuleIndex, opts OptionsCuisson, caps TextureCaps) *CielObjet {
	ciels, err := LitCielsNiveau(opts.moduleScenario())
	if err != nil {
		slog.WarnContext(ctx, "unreadable scenario skies: no sky object", "err", err)
		return nil
	}
	refs, err := LitReferencesCiel(opts.moduleScenario())
	if err != nil {
		slog.WarnContext(ctx, "unreadable structure sky references: skies in block order", "err", err)
	}
	for _, c := range ordreCiels(ciels, refs) {
		if c.Objet == 0 {
			continue
		}
		objet, err := idx.Extract(c.Objet)
		if err != nil {
			slog.WarnContext(ctx, "sky object not found", "id", fmt.Sprintf("%08x", c.Objet), "err", err)
			continue
		}
		mp := modeDuObjet(ctx, idx, objet, map[uint32]*RuntimeGeoAsset{}, 0)
		if mp == nil {
			slog.WarnContext(ctx, "sky object without model", "id", fmt.Sprintf("%08x", c.Objet))
			continue
		}
		var meshes []*Mesh
		for _, k := range mp.maillages {
			if me := mp.asset.Mesh(k); me != nil {
				meshes = append(meshes, me)
			}
		}
		out := cielDeMaillages(meshes, mp.materiaux)
		if out == nil {
			continue
		}
		out.Objet = c.Objet
		out.lisMateriaux(ctx, idx, cielCote(caps), caps.Couche)
		slog.InfoContext(ctx, "sky object read", "id", fmt.Sprintf("%08x", c.Objet), "skies", len(ciels),
			"vertices", len(out.Sommets)/3, "parts", len(out.Parts), "textures", len(out.Textures))
		return out
	}
	return nil
}

// cielDeMaillages joins the meshes into one vertex soup and splits their triangles by material,
// in the order of the materials' ranks; a part whose rank is outside `materiaux` goes under
// material 0. nil when there is no triangle.
func cielDeMaillages(meshes []*Mesh, materiaux []uint32) *CielObjet {
	out := &CielObjet{Textures: map[uint32]*TextureCiel{}}
	parRang := map[int][]uint32{}
	var rangs []int
	for _, me := range meshes {
		base := uint32(len(out.Sommets) / 3)
		for i, s := range me.Vertices {
			out.Sommets = append(out.Sommets, float32(s[0]), float32(s[1]), float32(s[2]))
			if uv := me.UV[0]; uv != nil && i < len(uv) {
				out.UV = append(out.UV, uv[i][0], uv[i][1])
			} else {
				out.UV = append(out.UV, 0, 0)
			}
		}
		for _, p := range me.Parts {
			if _, vu := parRang[p.Materiau]; !vu {
				rangs = append(rangs, p.Materiau)
			}
			for k := p.Debut; k < p.Debut+p.Compte && k < len(me.Triangles); k++ {
				t := me.Triangles[k]
				parRang[p.Materiau] = append(parRang[p.Materiau], base+uint32(t[0]), base+uint32(t[1]), base+uint32(t[2]))
			}
		}
	}
	for _, r := range rangs {
		if len(parRang[r]) == 0 {
			continue
		}
		var id uint32
		if r >= 0 && r < len(materiaux) {
			id = materiaux[r]
		}
		out.Parts = append(out.Parts, PartCiel{Materiau: id, Melange: melangeInconnuBrut, Indices: parRang[r]})
	}
	if len(out.Parts) == 0 {
		return nil
	}
	return out
}

// lisMateriaux reads each part's material (shader, blend, constants) and the textures whose terms
// count; a material or texture that cannot be read is logged and left out (the part keeps its
// geometry).
func (c *CielObjet) lisMateriaux(ctx context.Context, idx *ModuleIndex, coteHDR, coteImage int) {
	for i := range c.Parts {
		p := &c.Parts[i]
		if p.Materiau == 0 {
			continue
		}
		tag, err := idx.Extract(p.Materiau)
		if err != nil {
			slog.WarnContext(ctx, "sky material unreadable", "id", fmt.Sprintf("%08x", p.Materiau), "err", err)
			continue
		}
		mc, err := litMateriauCiel(tag)
		if err != nil {
			slog.WarnContext(ctx, "sky material unreadable", "id", fmt.Sprintf("%08x", p.Materiau), "err", err)
			continue
		}
		p.Shader, p.Melange = mc.shader, mc.melange
		k, ok := constantesCiel(mc.shader, mc.constantes)
		if !ok {
			slog.WarnContext(ctx, "sky material shader not decoded: geometry only", "id", fmt.Sprintf("%08x", p.Materiau), "shader", fmt.Sprintf("%08x", mc.shader))
			continue
		}
		p.Constantes = &k
		d := dispositionsCiel[mc.shader]
		// The unlit shaders multiply the self-illumination by the color map's alpha (C.a x S x
		// si_color x si_intensity, CONFIRMED in 68942a0a and c5362d5d), so their color map is read
		// whenever either term counts (Streets' 8011a072: albedo_tint 0, si_color not).
		if k.couleurUtile() || (k.Surface && k.emissifUtile()) {
			p.CarteCouleur = c.texture(ctx, idx, mc.textures[d.slotCouleur], coteHDR, coteImage)
		}
		if d.slotEmissif >= 0 && k.emissifUtile() {
			p.CarteEmissive = c.texture(ctx, idx, mc.textures[d.slotEmissif], coteHDR, coteImage)
		}
		if d.slotDecalage >= 0 && k.IntensiteDecalage != 0 {
			p.CarteDecalage = c.texture(ctx, idx, mc.textures[d.slotDecalage], coteHDR, coteImage)
		}
	}
}

// texture reads bitmap `id` once into c.Textures and returns it; 0 when it is 0 or unreadable.
func (c *CielObjet) texture(ctx context.Context, idx *ModuleIndex, id uint32, coteHDR, coteImage int) uint32 {
	if id == 0 {
		return 0
	}
	if _, deja := c.Textures[id]; deja {
		return id
	}
	lin, err := LitBitmapLineaire(idx, id, coteHDR)
	if err == nil {
		data, niveaux, peak := rgb9e5Niveaux(lin)
		c.Textures[id] = &TextureCiel{Bitmap: id, HDR: true, Largeur: lin.W, Hauteur: lin.H, Niveaux: niveaux, RGB9E5: data, Max: peak}
		return id
	}
	if !errors.Is(err, errPasHDR) {
		slog.WarnContext(ctx, "sky texture unreadable", "id", fmt.Sprintf("%08x", id), "err", err)
		return 0
	}
	t, err := LitBitmap(idx, id, coteImage)
	if err != nil {
		slog.WarnContext(ctx, "sky texture unreadable", "id", fmt.Sprintf("%08x", id), "err", err)
		return 0
	}
	c.Textures[id] = &TextureCiel{Bitmap: id, Largeur: t.Image.Rect.Dx(), Hauteur: t.Image.Rect.Dy(), Image: t.Image, SRGB: t.SRGB, Monocanal: t.Monocanal}
	return id
}

// materiauCiel: what the dome reads of a material tag.
type materiauCiel struct {
	shader     uint32
	melange    int
	textures   map[int]uint32
	constantes []byte
}

// litMateriauCiel reads a `mat ` tag's shader, blend mode, texture slots and constants (the same
// fields LitMateriau reads, without interpreting them).
func litMateriauCiel(tag []byte) (materiauCiel, error) {
	for _, ti := range tagCandidates(tag) {
		offs, targets, err := ti.rootBlockRefs()
		if err != nil {
			continue
		}
		rb, err := ti.rootBlockIndex()
		if err != nil {
			continue
		}
		rAbs, rSize := ti.blockAbs(rb)
		if rAbs < 0 || matOffShader+refOffGlobalID+4 > rSize || rAbs+rSize > len(tag) {
			continue
		}
		m := materiauCiel{shader: uint32(u32(tag, rAbs+matOffShader+refOffGlobalID)), melange: melangeInconnuBrut}
		for i, o := range offs {
			cible := targets[i]
			if o != matOffPostprocess || cible < 0 || cible >= ti.dataBlocks {
				continue
			}
			abs, size := ti.blockAbs(cible)
			if abs < 0 || size < postprocessStride || size%postprocessStride != 0 || abs+size > len(tag) {
				continue
			}
			m.melange = int(tag[abs+postOffMelange])
			pp := ti.postprocess(cible)
			m.textures, m.constantes = pp.textures, pp.constantes
		}
		return m, nil
	}
	return materiauCiel{}, fmt.Errorf("himap: unreadable tag %s", GroupeMateriau)
}

// errPasHDR: the bitmap is not BC6H (LitBitmapLineaire).
var errPasHDR = errors.New("himap: bitmap is not BC6H")

// LitBitmapLineaire decodes the first bitmap of a BC6H `bitm` tag to its linear values (no tone
// map), at the largest mip level whose larger side is at most `cote`, halved further when only a
// larger level reads (LitBitmap's level choice). errPasHDR for any other format.
func LitBitmapLineaire(idx *ModuleIndex, id uint32, cote int) (*FaceLineaire, error) {
	m, f, ok := idx.entree(id)
	if !ok || f.Group != GroupeBitmap {
		return nil, fmt.Errorf("himap: bitmap %#x absent from the indexed modules", id)
	}
	brut, err := m.Extract(f)
	if err != nil {
		return nil, err
	}
	tag := brut
	if n := f.HeaderSize + f.TagDataSize; n > 0 && n <= len(brut) {
		tag = brut[:n]
	}
	e, err := litEnteteBitmap(tag)
	if err != nil {
		return nil, err
	}
	fm, ok := bitmapdecode.Lookup(e.format)
	if !ok {
		return nil, fmt.Errorf("%w : %d", ErrFormatBitmap, e.format)
	}
	signed, bc6h := fm.BC6H()
	if !bc6h {
		return nil, errPasHDR
	}
	decode := func(d []byte, l, h int, disp bitmapdecode.Layout) (*FaceLineaire, error) {
		px, err := bitmapdecode.DecodeLinearBC6H(d, l, h, signed, disp)
		if err != nil {
			return nil, err
		}
		return (&FaceLineaire{W: l, H: h, Pix: px}).reduit(cote), nil
	}
	if f.ActualResourceSize > 0 {
		return decode(f.Donnees(brut), e.larg, e.haut, bitmapdecode.Tight)
	}
	niveaux, err := niveauxBitmap(m, f, e.nombre)
	if err != nil {
		return nil, err
	}
	derniere := fmt.Errorf("himap: bitmap %#x without a readable level", id)
	for k := 0; k < len(niveaux); k++ {
		r := niveaux[len(niveaux)-1-k]
		l, h := max(e.larg>>k, 1), max(e.haut>>k, 1)
		if max(l, h) > cote && k < len(niveaux)-1 {
			continue
		}
		octets, err := m.Extract(r)
		if err != nil {
			derniere = err
			continue
		}
		d := r.Donnees(octets)
		lin, err := decode(d, l, h, fm.ResourceLayout(len(d), l, h))
		if err != nil {
			derniere = err
			continue
		}
		return lin, nil
	}
	return nil, derniere
}

// rgb9e5Niveaux packs f and its box-filtered halvings (FaceLineaire.moitie) down to 1x1 as
// RGB9E5, level after level, and returns the bytes, the level count and the largest RGB value of
// level 0.
func rgb9e5Niveaux(f *FaceLineaire) ([]byte, int, float64) {
	peak := 0.0
	for i, v := range f.Pix {
		if i%4 != 3 {
			peak = max(peak, sainLineaire(v))
		}
	}
	var out []byte
	n := 0
	for {
		for i := 0; i+2 < len(f.Pix); i += 4 {
			p := rgb9e5(f.Pix[i], f.Pix[i+1], f.Pix[i+2])
			out = append(out, byte(p), byte(p>>8), byte(p>>16), byte(p>>24))
		}
		n++
		if f.W <= 1 && f.H <= 1 {
			return out, n, peak
		}
		f = f.moitie()
	}
}

// rgb9e5 packs a linear RGB value as DXGI_FORMAT_R9G9B9E5_SHAREDEXP / GL_RGB9_E5 (the
// EXT_texture_shared_exponent encoding: 9-bit mantissas in bits 0-8, 9-17, 18-26, a shared 5-bit
// exponent with bias 15 in bits 27-31, no implicit leading one). NaN and negatives go to 0, values
// past the format's largest (65408) to it.
func rgb9e5(r, g, b float32) uint32 {
	const (
		mant  = 9
		biais = 15
		maxE  = 31
	)
	plafond := float64(int(1)<<mant-1) / float64(int(1)<<mant) * math.Exp2(maxE-biais)
	borne := func(v float32) float64 {
		f := float64(v)
		if math.IsNaN(f) || f < 0 {
			return 0
		}
		return min(f, plafond)
	}
	rc, gc, bc := borne(r), borne(g), borne(b)
	mx := max(rc, gc, bc)
	exp := 0
	if mx > 0 {
		exp = max(-biais-1, int(math.Floor(math.Log2(mx)))) + 1 + biais
	}
	pas := math.Exp2(float64(exp - biais - mant))
	if int(math.Floor(mx/pas+0.5)) == 1<<mant {
		exp++
		pas *= 2
	}
	q := func(v float64) uint32 { return uint32(math.Floor(v/pas + 0.5)) }
	return q(rc) | q(gc)<<9 | q(bc)<<18 | uint32(exp)<<27
}

// rgb9e5Valeur unpacks rgb9e5's encoding (tests and diagnostics).
func rgb9e5Valeur(p uint32) [3]float64 {
	pas := math.Exp2(float64(int(p>>27) - 15 - 9))
	return [3]float64{float64(p&0x1ff) * pas, float64(p>>9&0x1ff) * pas, float64(p>>18&0x1ff) * pas}
}
