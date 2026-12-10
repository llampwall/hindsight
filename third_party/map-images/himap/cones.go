// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from infinite-library
// release/shafts mapextractor/internal/himap/cones.go.

// Package himap — cones.go: a level's light cones, the visible beams of light the scenario places
// (a shaft under a window, the glow around a lamp), each drawn with its `licn` (light cone) tag.
//
// PLACEMENTS (levl root +0x1C8, "scenario attached light cones", 0xC0 bytes each; community
// definition Z-15/Halo-Infinite-Tag-Editor Tag_Structures/levl.xml, offsets counted from it and
// checked against the live records, 6,006 records over the 33 levels): +0x0C position (3 f32,
// Halo axes), +0x18 facing (yaw, pitch, roll, radians), +0x58 the `licn` reference, +0x88 color
// (A, R, G, B f32: A is 1.0 on all 6,006), +0x98 intensity, +0x9C length, +0xA0 width, +0xA4 /
// +0xA8 camera near fade start / end, +0xAC / +0xB0 camera far fade start / end, +0xB4 flags
// (bit 0 "Start Disabled", set on 386).
//
// THE LIGHT CONE (`licn`, 0x88 root, Z-15 licn.xml): +0x10 flags, then a material (the `mat ` root
// from its +0x10, shifted by 4: +0x14 the shader `shdv`, +0x30 material parameters, +0x44 the
// postprocess definition, +0x6C alpha blend mode), +0x78 angle fade range, +0x7C angle fade cutoff
// (radians). Measured on all 60 tags: two shaders, 80482331 (50 tags: a base map and a detail
// map) and c019fd05 (10: the base map only), blend mode 9 (add_src_times_srcalpha) on every one.
//
// HOW THE GAME DRAWS ONE (DXC disassembly of both shaders, vertex e88a4015, pixel 18e19448 and
// c4017281; cbuffer cbLightConeVertexShaderConstants names lcPosition, lcDirection, lcSize,
// lcColor, the distance fades and lcAngleFadeRangeCutoff): a quad whose vertex POSITION.xy is
// scaled by lcSize; x runs along cross(lcDirection, the view direction to lcPosition), normalized,
// and y along lcDirection, so the beam turns about its own axis to face the camera. Its color is
// lcColor, its alpha lcColor.a times the distance fade (1 - sat(d x scale + offset) toward the
// camera, sat(d x scaleFar + offsetFar) past the far start, d the camera's distance to lcPosition)
// times the angle fade sat(asin(|cross(dir, view)|) x a + b). The pixel program multiplies the
// base map's color and alpha by it, the color by the detail map's red after its black and white
// points (80482331 only), and the alpha by a soft depth fade when the material enables it
// (DepthFadeRange); blended additively, source times its alpha.
package himap

import (
	"fmt"
	"image"
	"math"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// GroupeCone is the tag group of a light cone tag.
const GroupeCone = "licn"

const (
	// levlOffCones: the scenario's light cone placements; coneTaille, one record.
	levlOffCones    = 0x1C8
	coneTaille      = 0xC0
	coneOffPosition = 0x0C
	coneOffFacing   = 0x18
	coneOffRef      = 0x58
	coneOffCouleur  = 0x8C // R, G, B after the A at +0x88
	coneOffIntens   = 0x98
	coneOffLongueur = 0x9C
	coneOffLargeur  = 0xA0
	coneOffProche   = 0xA4
	coneOffLoin     = 0xAC
	coneOffFlags    = 0xB4
	coneFlagEteint  = 1 // "Start Disabled"

	// The `licn` root.
	licnTaille         = 0x88
	licnOffShader      = 0x14
	licnOffPostprocess = 0x44
	licnOffAngleFade   = 0x78
)

// ConeLumiere is one placed light cone (scenario placement or Forge light object cone).
type ConeLumiere struct {
	// Position, in Halo axes; Direction, the beam's axis, unit, Halo axes.
	Position, Direction [3]float64
	// Licn is the GlobalID of the `licn` tag that draws it.
	Licn uint32
	// Couleur (linear RGB) and Intensite: the beam's color and intensity (lcColor).
	Couleur   [3]float64
	Intensite float64
	// Longueur, Largeur: the quad's length along the axis and width across it, game units.
	Longueur, Largeur float64
	// Proche, Loin: the camera fades, [start, end] in game units.
	Proche, Loin [2]float64
}

// AnimationCone is a time-driven parameter of a light cone's material: a periodic function of
// time (seconds / Periode) that sets one constant (Cible: "baseScale", "baseOffsetU",
// "baseOffsetV", "detailScale", "detailOffsetU", "detailOffsetV", "black" or "white").
type AnimationCone struct {
	Cible    string      `json:"target"`
	Periode  float32     `json:"period"`
	Fonction FonctionJeu `json:"function"`
}

// DefinitionCone is what a `licn` gives the beams that use it.
type DefinitionCone struct {
	// Base, Detail: the base and detail bitmaps (Detail 0: the shader has none).
	Base, Detail uint32
	// TransformBase, TransformDetail: uv x (xy) + (zw), as the shader applies them.
	TransformBase, TransformDetail [4]float64
	// Noir, Blanc: the detail map's black and white points.
	Noir, Blanc float64
	// FonduProfondeur: the soft depth fade's range (game units), 0 when the material turns it off;
	// FonduInverse inverts it.
	FonduProfondeur float64
	FonduInverse    bool
	// AngleFondu: the angle fade's range and cutoff (radians).
	AngleFondu [2]float64
	// EcritIntensite: the material's writeLightingIntensity. The pixel program writes its second
	// target, the one the exposure meter reads, as lumH(color) with the cone's alpha only when it
	// is set, and 0 otherwise (80482331's 18e19448 lines 740-757, $Globals +132; c019fd05's
	// c4017281 lines 657-667, +84).
	EcritIntensite bool
	// ExpositionManuelle, Exposition: the material's manualExposure and exposureAmount. With
	// manualExposure set, the color after the view's exposure (pvExposure to pvAltExposure by its
	// lumH) becomes lerp(unexposed, exposed, exposureAmount), before both targets (18e19448 lines
	// 717-739, $Globals +124/+128; c4017281 lines 627-645, +76/+80).
	ExpositionManuelle bool
	Exposition         float64
	// Animations: the parameters animated over time.
	Animations []AnimationCone
}

// shaderCone is where a light cone shader keeps its constants ($Globals, bytes): the base map's
// texture slot is 0 for both, its transform at 16; detail < 0 for a shader without a detail map.
type shaderCone struct {
	detail, detailTransfo, noir, blanc int
	fondu, fonduInverse, fonduActif    int
	// ecritIntensite: the bool writeLightingIntensity (the cone writes the exposure meter's target).
	ecritIntensite int
	// manuelle, exposition: manualExposure (bool) and exposureAmount (float).
	manuelle, exposition int
}

// shadersCones: the two light cone shaders, their $Globals from the DXC listings.
var shadersCones = map[uint32]shaderCone{
	0x80482331: {detail: 40, detailTransfo: 64, noir: 88, blanc: 92, fondu: 112, fonduInverse: 116, fonduActif: 120, ecritIntensite: 132, manuelle: 124, exposition: 128},
	0xc019fd05: {detail: -1, detailTransfo: -1, noir: -1, blanc: -1, fondu: 64, fonduInverse: 68, fonduActif: 72, ecritIntensite: 84, manuelle: 76, exposition: 80},
}

const coneOffBaseTransfo = 16

// DirectionFacing is a scenario placement's forward axis from its facing (yaw, pitch, roll):
// PlacementScenario.Instance's Forward.
func DirectionFacing(f [3]float64) [3]float64 {
	sy, cy := math.Sincos(f[0])
	sp, cp := math.Sincos(f[1])
	return [3]float64{cy * cp, sy * cp, sp}
}

// LitConesLumiere returns the light cones the scenario of the map module places, omitting those
// flagged Start Disabled and those of no intensity or size.
func LitConesLumiere(cheminModuleCarte string) ([]ConeLumiere, error) {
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
	return litCones(ti)
}

func litCones(ti tagInfo) ([]ConeLumiere, error) {
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return nil, err
	}
	blk, n, err := childBlock(ti, racine, levlOffCones, coneTaille)
	if err != nil {
		return nil, fmt.Errorf("himap: %s: light cones: %w", groupeScenario, err)
	}
	if n == 0 {
		return nil, nil
	}
	abs, _ := ti.blockAbs(blk)
	var out []ConeLumiere
	for k := range n {
		if c, ok := coneDe(ti.tag, abs+k*coneTaille); ok {
			out = append(out, c)
		}
	}
	return out, nil
}

// coneDe reads the placement at o; false when it is disabled, names no `licn`, or draws nothing.
func coneDe(tag []byte, o int) (ConeLumiere, bool) {
	if tag[o+coneOffFlags]&coneFlagEteint != 0 {
		return ConeLumiere{}, false
	}
	ref := readTagRef(tag, o+coneOffRef)
	if ref.ID == 0 || ref.ID == nullGlobalID || ref.Group != GroupeCone {
		return ConeLumiere{}, false
	}
	c := ConeLumiere{
		Licn: ref.ID, Intensite: f32(tag, o+coneOffIntens),
		Longueur: f32(tag, o+coneOffLongueur), Largeur: f32(tag, o+coneOffLargeur),
		Proche: [2]float64{f32(tag, o+coneOffProche), f32(tag, o+coneOffProche+4)},
		Loin:   [2]float64{f32(tag, o+coneOffLoin), f32(tag, o+coneOffLoin+4)},
	}
	var facing [3]float64
	for k := 0; k < 3; k++ {
		c.Position[k] = f32(tag, o+coneOffPosition+4*k)
		facing[k] = f32(tag, o+coneOffFacing+4*k)
		c.Couleur[k] = f32(tag, o+coneOffCouleur+4*k)
	}
	c.Direction = DirectionFacing(facing)
	if !(c.Intensite > 0) || !(c.Longueur > 0) || !(c.Largeur > 0) {
		return ConeLumiere{}, false
	}
	return c, true
}

// DefinitionDeCone decodes the `licn` tag raw. Returns an error when the tag does not read, or
// its shader is not one of the two light cone shaders (shadersCones).
func DefinitionDeCone(raw []byte) (DefinitionCone, error) {
	ti, err := meilleurTagInfo(raw)
	if err != nil {
		return DefinitionCone{}, err
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return DefinitionCone{}, err
	}
	rabs, rtaille := ti.blockAbs(racine)
	if rtaille != licnTaille {
		return DefinitionCone{}, fmt.Errorf("himap: %s: root of %#x bytes, %#x expected", GroupeCone, rtaille, licnTaille)
	}
	shader := readTagRef(raw, rabs+licnOffShader).ID
	sc, ok := shadersCones[shader]
	if !ok {
		return DefinitionCone{}, fmt.Errorf("himap: %s: unknown shader %08x", GroupeCone, shader)
	}
	d := DefinitionCone{AngleFondu: [2]float64{f32(raw, rabs+licnOffAngleFade), f32(raw, rabs+licnOffAngleFade+4)}}
	pp, n, err := childBlock(ti, racine, licnOffPostprocess, postprocessStride)
	if err != nil || n != 1 {
		return DefinitionCone{}, fmt.Errorf("himap: %s: postprocess (%d) %v", GroupeCone, n, err)
	}
	lu := ti.postprocess(pp)
	c := lu.constantes
	reel := func(off int) float64 {
		if off < 0 || off+4 > len(c) {
			return 0
		}
		return f32(c, off)
	}
	transfo := func(off int) [4]float64 {
		if off < 0 || off+16 > len(c) {
			return [4]float64{1, 1, 0, 0}
		}
		return [4]float64{reel(off), reel(off + 4), reel(off + 8), reel(off + 12)}
	}
	d.Base = lu.textures[0]
	if d.Base == 0 {
		return DefinitionCone{}, fmt.Errorf("himap: %s: no base map", GroupeCone)
	}
	d.TransformBase = transfo(coneOffBaseTransfo)
	d.TransformDetail = [4]float64{1, 1, 0, 0}
	d.Blanc = 1
	if sc.detail >= 0 {
		d.Detail = lu.textures[sc.detail]
		d.TransformDetail = transfo(sc.detailTransfo)
		d.Noir, d.Blanc = reel(sc.noir), reel(sc.blanc)
	}
	if sc.fonduActif+4 <= len(c) && u32(c, sc.fonduActif) != 0 {
		d.FonduProfondeur = reel(sc.fondu)
		d.FonduInverse = u32(c, sc.fonduInverse) != 0
	}
	d.EcritIntensite = sc.ecritIntensite+4 <= len(c) && u32(c, sc.ecritIntensite) != 0
	d.ExpositionManuelle = sc.manuelle+4 <= len(c) && u32(c, sc.manuelle) != 0
	d.Exposition = reel(sc.exposition)
	for _, a := range lu.animes {
		if cible := cibleAnimationCone(sc, a); cible != "" {
			d.Animations = append(d.Animations, AnimationCone{Cible: cible, Periode: a.Periode, Fonction: a.Fonction})
		}
	}
	return d, nil
}

// cibleAnimationCone names the constant a time-driven periodic animated parameter sets; "" for
// one the viewer does not play.
func cibleAnimationCone(sc shaderCone, a ParametreAnime) string {
	if !a.SurTemps() || a.Fonction.Type != fonctionPeriodique || a.Fonction.Plage || len(a.Fonction.Periodiques) == 0 || !(a.Periode > 0) {
		return ""
	}
	transfo := func(prefixe string) string {
		switch a.Sorte {
		case AnimeEchelle:
			return prefixe + "Scale"
		case AnimeDecalageX:
			return prefixe + "OffsetU"
		case AnimeDecalageY:
			return prefixe + "OffsetV"
		}
		return ""
	}
	switch {
	case a.Octet == coneOffBaseTransfo:
		return transfo("base")
	case sc.detailTransfo >= 0 && a.Octet == sc.detailTransfo:
		return transfo("detail")
	case a.Sorte == AnimeValeur && sc.noir >= 0 && a.Octet == sc.noir:
		return "black"
	case a.Sorte == AnimeValeur && sc.blanc >= 0 && a.Octet == sc.blanc:
		return "white"
	}
	return ""
}

// ConesDecodes holds each decoded `licn` definition and each bitmap's image and sRGB flag.
type ConesDecodes struct {
	Definitions map[uint32]DefinitionCone
	Images      map[uint32]*image.NRGBA
	// SRGB records which bitmaps use the sRGB curve (Texture.SRGB).
	SRGB map[uint32]bool
}

// LitDefinitionsCones decodes the `licn` tags of `cs` and their bitmaps (at most `cote` on a
// side), searched in the map's module then the global ones (reflectionProbeIndex).
func LitDefinitionsCones(cheminModuleCarte string, cs []ConeLumiere, cote int) (ConesDecodes, int, error) {
	out := ConesDecodes{Definitions: map[uint32]DefinitionCone{}, Images: map[uint32]*image.NRGBA{}, SRGB: map[uint32]bool{}}
	if len(cs) == 0 {
		return out, 0, nil
	}
	idx, err := reflectionProbeIndex(cheminModuleCarte)
	if err != nil {
		return out, 0, err
	}
	defer func() { _ = idx.Close() }()
	dec, echecs := LitDefinitionsConesIdx(idx, cs, cote)
	return dec, echecs, nil
}

// LitDefinitionsConesIdx decodes the `licn` tags of `cs` and their bitmaps from an already open
// cross-module index (covering both `pc/` bitmaps and `any/` `licn` tags).
func LitDefinitionsConesIdx(idx *ModuleIndex, cs []ConeLumiere, cote int) (ConesDecodes, int) {
	out := ConesDecodes{Definitions: map[uint32]DefinitionCone{}, Images: map[uint32]*image.NRGBA{}, SRGB: map[uint32]bool{}}
	if len(cs) == 0 || idx == nil {
		return out, 0
	}
	echecs := 0
	essayes := map[uint32]bool{}
	charge := func(id uint32) bool {
		if id == 0 || id == nullGlobalID {
			return false
		}
		if _, ok := out.Images[id]; ok {
			return true
		}
		if essayes[id] {
			return false
		}
		essayes[id] = true
		t, err := LitBitmap(idx, id, cote)
		if err != nil {
			echecs++
			return false
		}
		out.Images[id] = t.Image
		out.SRGB[id] = t.SRGB
		return true
	}
	vus := map[uint32]bool{}
	for _, c := range cs {
		if vus[c.Licn] {
			continue
		}
		vus[c.Licn] = true
		// The whole entry, not trimmed to header + tag data: the material constants block lies
		// past them (a trimmed licn reads with every constant 0).
		raw, _, err := idx.ExtractEntree(GroupeCone, c.Licn)
		if err != nil {
			echecs++
			continue
		}
		d, err := DefinitionDeCone(raw)
		if err != nil {
			echecs++
			continue
		}
		if !charge(d.Base) {
			continue
		}
		if !charge(d.Detail) {
			d.Detail = 0
		}
		out.Definitions[c.Licn] = d
	}
	return out, echecs
}
