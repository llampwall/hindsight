// Package himap — decoupe.go : quel masque de decoupe alpha un materiau applique.
//
// Les materiaux des cartes n'ont plus leur bloc de parametres nommes : seul le postprocess
// reste, des textures rangees par EMPLACEMENT (l'octet ou le shader compile les lit) et un
// tableau de constantes. Le sens d'un emplacement depend donc du shader. La table vient de
// `TheHaloArchive/ekur` (`ekur_materials`, faits lus : identifiant de shader, emplacement du
// masque, octet du bloc `AlphaInfo` : transformation sur 4 flottants puis puissance, ajout,
// seuil) ; un shader absent de la table n'a pas de decoupe connue et reste plein.
package himap

import (
	"encoding/binary"
	"math"

	"github.com/JGtm/halo-infinite-files-reader/mapvar" // LOCAL-CHANGE (infinite-theater-3d, onyx): decoupeParNoms
)

// Disposition du postprocess (premier enregistrement) : le bloc des textures a +0 (56 o :
// reference du bitmap, registre de sa transformation a +0x28, emplacement a +0x2A), le bloc des
// constantes a +0x58 (16 o).
const (
	postOffTextures    = 0x00
	postOffConstantes  = 0x58
	textureStride      = 56
	textureOffTransfo  = 0x28
	textureOffEmplace  = 0x2A
	constanteStride    = 16
	seuilDecoupeDefaut = 0.5
)

// roleDecoupe : l'emplacement du masque et l'octet des constantes ou commence son `AlphaInfo`
// (-1 : pas d'`AlphaInfo`, transformation identite et seuil par defaut).
type roleDecoupe struct{ emplacement, infos int }

const (
	infoOffPuissance = 16 // apres la transformation (4 flottants)
	infoOffAjout     = 20
	infoOffSeuil     = 24
)

var rolesDecoupe = map[uint32]roleDecoupe{
	// rohm_1_mm_cone_alpha
	0xb125c3cf: {240, 256},
	// rohm_1_alpha
	0x4a13c07c: {192, 208},
	0x70d10617: {192, 208},
	// diffuse
	// LOCAL-CHANGE (infinite-theater-3d, 2026-12-30): 41bbd6ad has no row. It never clips and has no
	// alpha map: its byte 196 is `tod_threshold`. Of the rows below only 5a4ba711 clips in the game.
	// 0325d014, 14499d29 and 9337a7cc never do, their slot 196 is the opacity of an alpha-blended
	// material; the row stays because such a material goes out solid here (Materiau.Opaque), so the
	// cut is all that opens it. It is wrong on their opaque materials.
	0x0325d014: {196, -1},
	0x14499d29: {196, -1},
	0x5a4ba711: {196, -1},
	0x9337a7cc: {196, -1},
	// LOCAL-CHANGE (infinite-theater-3d): terrain decorators (grass clumps, couches_noms.go):
	// the cutout is the alpha of the map at slot 76 (`surface_normal_map`).
	0xbd7bb1c4: {76, -1},
	0xd313108e: {76, -1},
}

// nomAtlasFeuillage (LOCAL-CHANGE (infinite-theater-3d)) : the name of a foliage shader's leaf
// atlas color map (couches_noms.go, "Atlas de feuillage"). Its alpha is the leaves' coverage
// (measured on Fortress's bush, pine and branch atlases), so a shader that binds it is cut by
// that alpha.
const nomAtlasFeuillage = 0xca775400

// atlasFeuillageParShader (LOCAL-CHANGE (infinite-theater-3d)) : foliage shaders that bind their
// leaf atlas under another name, by slot. 669c3e5e binds the bush atlas under the panel atlas's
// name (`0xdaef076c`, slot 4): Fortress's Snow Covered Pine Bush Cluster A MP.
var atlasFeuillageParShader = map[uint32]int{0x669c3e5e: 4}

// decoupeAtlasFeuillage (LOCAL-CHANGE (infinite-theater-3d)) : the cut by the alpha of the leaf
// atlas the shader binds (nomAtlasFeuillage, atlasFeuillageParShader); nil when it binds none.
// An alpha-only cut: an atlas without transparency stays opaque (glb.go).
// LOCAL-CHANGE (infinite-theater-3d, 2026-12-30): nil too when the shader declares no clip threshold
// (`ac_threshold`). The atlas's name is that of any surface color map: the plain diffuse shaders
// 41bbd6ad, 9d1387c5 and c1505561 bind theirs under it, declare no threshold and have no pixel
// program in their depth-only pass, so the game never cuts them. Their map's alpha is not a
// coverage: read as one it removed the bodies of twelve weapon charms.
func decoupeAtlasFeuillage(shader uint32, params ParametresShader, textures map[int]uint32) *Decoupe {
	if _, coupe := params[nomSeuilDecoupe]; !coupe {
		return nil
	}
	o, ok := atlasFeuillageParShader[shader]
	if !ok {
		o, ok = params[nomAtlasFeuillage]
	}
	if !ok {
		return nil
	}
	id, ok := textures[o]
	if !ok {
		return nil
	}
	return &Decoupe{Bitmap: id, Echelle: [2]float32{1, 1}, Puissance: 1, Seuil: seuilDecoupeDefaut, AlphaSeul: true}
}

// Names of the depth-only alpha clip a level shader declares in its $Globals (LOCAL-CHANGE
// (infinite-theater-3d, onyx)): murmur3 of the field names (mapvar.LabelHash).
var (
	nomAlphaPuissance = uint32(mapvar.LabelHash("alpha_power"))
	nomAlphaAjout     = uint32(mapvar.LabelHash("alpha_add"))
	nomSeuilDecoupe   = uint32(mapvar.LabelHash("ac_threshold"))
)

// decoupeParNoms (LOCAL-CHANGE (infinite-theater-3d, onyx)) : the alpha clip of a layered level
// shader that declares alpha_power, alpha_add and ac_threshold (Streets' torn posters, shader
// 4c8f46d6). The game's depth-only program discards where
// alpha_add + pow(color_map.a, alpha_power) < ac_threshold, on its first layer's color map
// (infinite-library poster-clip-dxil.md, CONFIRMED from DXIL: $Globals register 12 x/y/z, bytes
// 192/196/200; mat_df7b57de reads 1, 0, 0.3). Its depth pre-pass and equal-depth G-buffer pass
// make the holes visible in the main view; the viewer has no pre-pass, so the cut is carried as a
// Decoupe on that color map (AlphaSeul, like a foliage atlas) and the viewer alpha-tests both its
// main draw and its shadow. nil when the shader does not declare all three, when the material's
// first layer is not a color map, or when the threshold cuts nothing (not above 0). A power that is
// not above 0 reads 1, as decoupeDuShader does.
func decoupeParNoms(params ParametresShader, constantes []byte, c *Couches) *Decoupe {
	if params == nil || c == nil || len(c.Couches) == 0 {
		return nil
	}
	k := c.Couches[0]
	if k.Sorte != CoucheCouleur || k.Bitmap == 0 {
		return nil
	}
	var o [3]int
	for i, nom := range [3]uint32{nomAlphaPuissance, nomAlphaAjout, nomSeuilDecoupe} {
		v, ok := params[nom]
		if !ok || v < 0 || v+4 > len(constantes) {
			return nil
		}
		o[i] = v
	}
	lc := lecteurConstantes(constantes)
	p, a, s := lc.f(o[0]), lc.f(o[1]), lc.f(o[2])
	if !(s > 0) {
		return nil
	}
	if !(p > 0) {
		p = 1
	}
	return &Decoupe{Bitmap: k.Bitmap, Echelle: [2]float32{1, 1}, Puissance: p, Ajout: a, Seuil: s, AlphaSeul: true, Noms: true}
}

// Canal (LOCAL-CHANGE (infinite-theater-3d, onyx)): Decoupe.Canal's four explicit values.
const (
	canalRouge = 1
	canalVert  = 2
	canalBleu  = 3
	canalAlpha = 4
)

// Generic alpha-cutout threshold field names (LOCAL-CHANGE (infinite-theater-3d, onyx),
// infinite-library sweep-cutout.md): a level shader that declares one of these in its $Globals
// discards where a texture it also declares, at a channel the formula names, reads below it.
// `ac_threshold` is the engine's main marker (nomSeuilDecoupe, almost every family);
// `tod_threshold`, `decalNormalClipThreshold` and `particleAlphaClipThreshold` are the same
// shape under other engine subsystems' own field names (time-of-day, decal normal clip,
// particle systems). All four are murmur3 of the field text (mapvar.LabelHash), the same
// convention nomAlphaPuissance/nomAlphaAjout/nomSeuilDecoupe already use.
var nomsSeuilsGeneriques = []uint32{
	nomSeuilDecoupe, // ac_threshold
	uint32(mapvar.LabelHash("tod_threshold")),
	uint32(mapvar.LabelHash("decalNormalClipThreshold")),
	uint32(mapvar.LabelHash("particleAlphaClipThreshold")),
}

// hashTexture : the declared parameter name of a texture CSV-named `nom` in
// infinite-library's ac-threshold-family.csv ("surface_color_map" etc., DXC's own compiled
// field name) carries, on every shader checked, the engine's real declared name with a
// "_texture" suffix: hashTexture("alpha_map") == nomCarteAlpha (0xaa8e74ef),
// hashTexture("macro_coh_texture") == nomHauteurMacro (0xcdfccd37),
// hashTexture("surface_color_map") == 0x9d92f94d (nomsSurfaces[1].couleur, couches_noms.go) —
// CONFIRMED against onyx's own already-known hashes for those three, by a scratch
// mapvar.LabelHash check against this file's constants (removed after the check).
func hashTexture(nom string) uint32 { return uint32(mapvar.LabelHash(nom + "_texture")) }

// familleDecoupeGenerique : one static-material alpha-cutout texture family from
// infinite-library's ac-threshold-family.csv (texture name, channel its own alpha test reads).
// Deliberately excludes families whose CSV raw_condition is not the plain
// `texture.channel < threshold` compare (or that shape's add+pow variant) on every row read:
// Dissolve_Mask / DissolveTexture2 / the Diffuse_Map and UV_Distortion rows that carry a
// SoftClip_forHair hair term (a VFX reveal progress, not a material look, sweep-cutout.md row
// 10); sdf_bitmap (a smoothstep-shaped SDF edge on some of its rows — "needs the dist2 term
// read before it's safe to generalize", sweep-cutout.md row 6); layer1_control_map and
// slot_0/2/3_color_map (rows that blend in a second Forge layer's own opacity, not a bare
// compare); tod_noise_map (time-of-day blended, sweep-cutout.md: "not traced past the leaf").
// layer1_color_map is left to decoupeParNoms, which already covers its add+pow shape through
// the material's own first color layer; listing it again here would just race that function for
// the same materials.
var famillesDecoupeGenerique = []struct {
	nom   uint32
	canal int
}{
	{hashTexture("surface_color_map"), canalAlpha},     // 2f41fa3a, 6cb3add7: biggest uncovered family
	{hashTexture("alpha_map"), canalRouge},              // 4a8713ab: always declares alpha_power/alpha_add too
	{hashTexture("macro_coh_texture"), canalAlpha},
	{hashTexture("macrocoh"), canalAlpha},                // same family under a shortened declared name
	{hashTexture("macro_transparency_map"), canalVert},
	{hashTexture("grayscale_map"), canalBleu},            // c406a4d4, dd26a1d3
}

// decoupeGenerique (LOCAL-CHANGE (infinite-theater-3d, onyx)) : the alpha-cutout of an opaque
// level shader that declares one of the four generic threshold fields AND one of
// famillesDecoupeGenerique's own texture names, on the texture and channel the CSV's DXIL slice
// found its real alpha test samples (infinite-library ac-threshold-family.csv): the shader's
// threshold field names the cbuffer offset of its own seuil; the texture name's own declared
// register (ParametresShader) resolves to the material's bound bitmap (textures), independent of
// whatever the material's visible layer-0 color map is — grayscale_map, macro_coh_texture and
// macro_transparency_map are measured to be a DIFFERENT bitmap from the diffuse layer on their
// families (couches_hauteur.go, couches_noms.go), not its own alpha. When the shader also
// declares alpha_power and alpha_add (the same add+pow shape decoupeParNoms already reads on a
// material's own first color layer), it applies here too, on this texture instead. nil when no
// known field, no known texture name, no bound bitmap, or a threshold that cuts nothing (not
// above 0, decoupeDuShader's own rule).
func decoupeGenerique(params ParametresShader, textures map[int]uint32, constantes []byte) *Decoupe {
	if params == nil {
		return nil
	}
	seuilOffset := -1
	for _, nom := range nomsSeuilsGeneriques {
		if o, ok := params[nom]; ok {
			seuilOffset = o
			break
		}
	}
	if seuilOffset < 0 || seuilOffset+4 > len(constantes) {
		return nil
	}
	lc := lecteurConstantes(constantes)
	seuil := lc.f(seuilOffset)
	if !(seuil > 0) {
		return nil
	}
	for _, f := range famillesDecoupeGenerique {
		o, ok := params[f.nom]
		if !ok {
			continue
		}
		id, ok := textures[o]
		if !ok {
			continue
		}
		d := &Decoupe{Bitmap: id, Echelle: [2]float32{1, 1}, Puissance: 1, Seuil: seuil, AlphaSeul: true, Noms: true, Canal: f.canal}
		po, okP := params[nomAlphaPuissance]
		ao, okA := params[nomAlphaAjout]
		if okP && okA && po >= 0 && po+4 <= len(constantes) && ao >= 0 && ao+4 <= len(constantes) {
			if p := lc.f(po); p > 0 {
				d.Puissance = p
			}
			d.Ajout = lc.f(ao)
		}
		return d
	}
	return nil
}

// postprocessLu : le premier enregistrement d'un bloc postprocess. `textures` : emplacement ->
// GlobalID de bitmap ; `transfos` : emplacement -> registre de sa transformation (-1 : aucune).
type postprocessLu struct {
	textures   map[int]uint32
	transfos   map[int]int
	constantes []byte
	// animes (LOCAL-CHANGE (infinite-theater-3d)): the animated parameters (emissif_fonctions.go).
	animes []ParametreAnime
	// ordre (LOCAL-CHANGE (infinite-theater-3d, onyx), ported from infinite-library 33bd403): the
	// SAME texture records as `textures`, in their raw file order. The macro-layered object shaders
	// (couches_macrolayer.go) declare a bitmap parameter's register as the ordinal rank of its
	// texture record, not the `emplacement` byte; only that reader uses this field.
	ordre []posteTexture
}

// posteTexture est un enregistrement du bloc des textures d'un postprocess, dans son ordre brut.
// LOCAL-CHANGE (infinite-theater-3d, onyx): ported from infinite-library 33bd403.
type posteTexture struct {
	bitmap   uint32
	registre int // -1 : aucune transformation
}

func (ti tagInfo) postprocess(bloc int) postprocessLu {
	sous := ti.sousBlocsParOffset(bloc)
	pp := postprocessLu{textures: map[int]uint32{}, transfos: map[int]int{}}
	if abs, size, ok := ti.blocValide(sous, postOffTextures); ok {
		for k := 0; k+textureStride <= size; k += textureStride {
			id := uint32(u32(ti.tag, abs+k+refOffGlobalID))
			registre := int(int16(u16(ti.tag, abs+k+textureOffTransfo)))
			pp.ordre = append(pp.ordre, posteTexture{bitmap: id, registre: registre})
			if id != 0 && id != math.MaxUint32 {
				o := int(u16(ti.tag, abs+k+textureOffEmplace))
				pp.textures[o] = id
				pp.transfos[o] = registre
			}
		}
	}
	if abs, size, ok := ti.blocValide(sous, postOffConstantes); ok {
		pp.constantes = ti.tag[abs : abs+size-size%constanteStride]
	}
	pp.animes = ti.parametresAnimes(bloc) // LOCAL-CHANGE (infinite-theater-3d)
	return pp
}

// blocValide resout un sous-bloc par son offset de champ et verifie qu'il tient dans le tag.
func (ti tagInfo) blocValide(sous map[int]int, champ int) (abs, size int, ok bool) {
	c, ok := sous[champ]
	if !ok || c < 0 || c >= ti.dataBlocks {
		return 0, 0, false
	}
	abs, size = ti.blockAbsSection(c)
	return abs, size, abs >= 0 && size > 0 && abs+size <= len(ti.tag)
}

// decoupeDuShader applique la table : nil si le shader n'a pas de masque connu ou si le
// materiau ne fournit pas la texture de son emplacement.
func decoupeDuShader(shader uint32, textures map[int]uint32, constantes []byte) *Decoupe {
	r, ok := rolesDecoupe[shader]
	if !ok {
		return nil
	}
	id, ok := textures[r.emplacement]
	if !ok {
		return nil
	}
	d := &Decoupe{Bitmap: id, Echelle: [2]float32{1, 1}, Puissance: 1, Seuil: seuilDecoupeDefaut}
	if r.infos < 0 || r.infos+infoOffSeuil+4 > len(constantes) {
		return d
	}
	f := func(o int) float32 { return math.Float32frombits(binary.LittleEndian.Uint32(constantes[r.infos+o:])) }
	if sx, sy := f(0), f(4); sx != 0 && sy != 0 && !math.IsNaN(float64(sx)) && !math.IsNaN(float64(sy)) {
		d.Echelle = [2]float32{sx, sy}
		d.Decalage = [2]float32{f(8), f(12)}
	}
	if p := f(infoOffPuissance); p > 0 && !math.IsInf(float64(p), 0) {
		d.Puissance = p
	}
	if a := f(infoOffAjout); a > -1 && a < 1 {
		d.Ajout = a
	}
	if s := f(infoOffSeuil); s > 0 && s <= 1 {
		d.Seuil = s
	}
	return d
}
