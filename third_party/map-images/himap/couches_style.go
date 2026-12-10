// Package himap — couches_style.go : LOCAL-CHANGE (infinite-theater-3d).
//
// Copyright (c) 2026 The Halo Archive (ekur, GPL-3.0-or-later), ported to AGPL-3.0.
//
// Les materiaux dessines par les shaders « Layered » (shader 0xdb8cbebb et famille) ne lient
// aucune carte de couleur : leur apparence vient du bloc style_info du tag `mat `, resolu par
// les tables de style du jeu, comme le fait ekur (material_coating.rs) :
//
//	style_info.material_style (mwsy) -> style par defaut (« default ») -> palette (mwpl)
//	region du materiau -> couche de chaque intention -> echantillon (mwsw)
//
// LOCAL-CHANGE (infinite-theater-3d): a Forge object's material draws the style its `rtmp`
// palette names (styleDePalette, zonesNommees) when its stylelist carries it, before
// « default »: most Forge object stylelists have no « default », and their first style is an
// orange swatch the game does not show (Solitude, docs/SOLVED.md "Forge style colors").
//
// Ekur's HIMS shader (addon/src/nodes/hims.py, infinite_masking_sorter.py, infinite_color.py)
// then draws the material from up to seven ZONES and its own textures:
//
//	color = zone 1; zone k = 2..7 laid over it by Mask0 R, G, B then Mask1 R, G, B
//	grime laid last by clamp(ASG.B + grime amount - 1)
//	color x ASG.R (ambient occlusion); the material's own normal map under the zones' detail
//	a base intention among TRANSPARENT_INTENTIONS cuts the surface where the ASG alpha is low
//
// A zone draws its swatch: the gradient map's red is the index into the variant's bottom /
// middle / top colors (layer.py, color_mixer.py), on UV0 scaled by the material's texel density
// times the swatch's transform (better_uv_scaling.py). The viewer composes four layers under one
// mask (glb_couches.go): the build keeps the first zone, then the next enabled zones and grime
// (three at most), and writes their weights into one mask image (MasqueStyle).
//
// Not drawn: scratches (ASG.G), emission, damage and the swatches' own roughness maps. The
// structures come from ekur_definitions (material.rs, material_styles.rs, material_palette.rs,
// material_swatch.rs); their FieldBlocks are block references (count at +16 of the reference,
// entries in the target block) and their FieldReferences carry the GlobalID at +8.
package himap

import (
	"encoding/binary"
	"math"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// LecteurStyles rend le tag de style (mwsy, mwpl ou mwsw) d'un GlobalID, false quand l'id est
// absent des modules.
type LecteurStyles func(id uint32) (tagInfo, bool)

// lecteurStyles lit chaque tag de style une fois dans les modules de materiaux.
func lecteurStyles(idx *ModuleIndex) LecteurStyles {
	type cache struct {
		ti tagInfo
		ok bool
	}
	lus := map[uint32]cache{}
	return func(id uint32) (tagInfo, bool) {
		if c, deja := lus[id]; deja {
			return c.ti, c.ok
		}
		var c cache
		if g, _, ok := idx.Lookup(id); ok && (g == "mwsy" || g == "mwpl" || g == "mwsw") {
			if tag, err := idx.Extract(id); err == nil {
				for _, ti := range tagCandidates(tag) {
					if _, _, err := ti.rootBlockRefs(); err == nil {
						c = cache{ti: ti, ok: true}
						break
					}
				}
			}
		}
		lus[id] = c
		return c.ti, c.ok
	}
}

// Bloc style_info du tag `mat ` (root 0x88, ekur MaterialTag) : FieldBlock a 0x74 du root,
// une entree de 0x5C.
const (
	styleOffRef        = 0x74
	styleTaille        = 0x5C
	styleOffStyle      = 0x08 // stylelist (mwsy), GlobalID du FieldReference a +0x08
	styleOffRegion     = 0x38
	styleOffIntention  = 0x3C // base, then Mask0 R, G, B and Mask1 R, G, B (seven string ids)
	styleOffSupportees = 0x58 // MaterialStyleShaderSupportedLayers: 0: 1, 1: 4, 2: 7, 3: none
	zonesMax           = 7
	// styleDefaut : le nom de la region « default » (ekur DEFAULT_STYLE_NAME).
	styleDefaut = 1120495519
	// regionToutes : the style region every material region falls back to (Ekur ANY_REGION).
	regionToutes = 192819851
)

// intentionsTransparentes : base intentions whose zones are cut by the ASG alpha (Ekur
// TRANSPARENT_INTENTIONS, layered_shader.py).
var intentionsTransparentes = map[int32]bool{-783606968: true, -1010104944: true}

// Parametres d'un materiau (ekur MaterialParameter, 0x9C) : FieldBlock a 0x2C du root.
const (
	matOffParametres = 0x2C
	parametreTaille  = 0x9C
	parametreOffBmp  = 0x08 + refOffGlobalID
	parametreOffReel = 0x34
	parametreOffVec  = 0x38
	// Names of the parameters a layered material binds (ekur layered_shader.rs).
	paramNormale = 2142563353
	paramMasque0 = -1869712910
	paramMasque1 = -1677269129
	paramASG     = -447337164
	paramDensite = 523899303
)

// parametresStyle : the textures and texel density a layered Forge material binds.
type parametresStyle struct {
	normale, masque0, masque1, asg uint32
	densite                        [2]float32
}

// litParametresStyle lit le bloc de parametres (abs, size) ; un bitmap absent vaut 0, une
// densite absente (1, 1).
func litParametresStyle(tag []byte, abs, size int) parametresStyle {
	p := parametresStyle{densite: [2]float32{1, 1}}
	if size%parametreTaille != 0 {
		return p
	}
	for e := abs; e+parametreTaille <= abs+size && e+parametreTaille <= len(tag); e += parametreTaille {
		bmp := uint32(u32(tag, e+parametreOffBmp))
		if bmp == 0xffffffff {
			bmp = 0
		}
		switch int32(u32(tag, e)) {
		case paramNormale:
			p.normale = bmp
		case paramMasque0:
			p.masque0 = bmp
		case paramMasque1:
			p.masque1 = bmp
		case paramASG:
			p.asg = bmp
		case paramDensite:
			// Ekur: texel_density = (real, vector.x); the material offset (vector.y, .z) is 0 on
			// every Forge material measured and is not applied.
			if d := [2]float32{f32limite(tag, e+parametreOffReel), f32limite(tag, e+parametreOffVec)}; d[0] > 0 && d[1] > 0 {
				p.densite = d
			}
		}
	}
	return p
}

// mwsy (ekur MaterialStylesTag, root 0xB0).
const (
	mwsyOffRegions    = 0x10 // FieldBlock MaterialRegion (0x18)
	mwsyOffStyles     = 0x50 // FieldBlock MaterialStyle (0x5C)
	mwsyTailleStyle   = 0x5C
	mwsyOffPalette    = 0x0C // FieldReference a +0x04, GlobalID a +8
	mwsyOffRayure     = 0x30 // scratch_amount (f32)
	mwsyOffSalete     = 0x34 // grime_type (string id), grime_amount a +0x38
	mwsyOffQuantite   = 0x38
	mwsyOffRegionsS   = 0x3C // FieldBlock MaterialStyleRegion (0x28)
	mwsyTailleRegion  = 0x18
	mwsyOffIntentions = 0x04 // FieldBlock IntentionConversionElement (4 o)
	mwsyTailleStyleR  = 0x28
	mwsyOffCouches    = 0x08 // FieldBlock MaterialLayer (0x48)
	mwsyTailleCouche  = 0x48
	mwsyOffNomCouche  = 0x08
)

// mwpl (ekur MaterialPaletteTag, root 0x28).
const (
	mwplOffSwatches         = 0x10 // FieldBlock MaterialSwatchEntry (0x38)
	mwplTailleSwatch        = 0x38
	mwplOffSwatch           = 0x0C // FieldReference a +0x04, GlobalID a +8
	mwplOffCouleur          = 0x20
	mwplOffEmissifIntensite = 0x28 // emissive_intensity (f32)
	mwplOffEmissifQuantite  = 0x2C // emissive_amount (f32)
)

// mwsw (ekur MaterialSwatchTag, root 0xA8).
const (
	mwswOffTransfo  = 0x10 // color_and_roughness_texture_transform (2 floats)
	mwswOffTransfoN = 0x18 // normal_texture_transform (2 floats)
	mwswOffDegrade  = 0x28 // FieldReference a +0x20, GlobalID a +8
	mwswOffNormale  = 0x4C // FieldReference a +0x44, GlobalID a +8 (0 : aucune)
	mwswOffRugW     = 0x3C
	mwswOffRugN     = 0x40
	mwswOffMetal         = 0x60
	mwswOffRayureCouleur = 0x70 // scratch_color (3 f32, linear RGB)
	mwswOffRayureRug     = 0x80 // scratch_roughness (f32)
	mwswOffRayureMetal   = 0x84 // scratch_metallic (f32)
	mwswOffVariants      = 0x94 // FieldBlock MaterialColorVariant (0x30)
	mwswTailleVar   = 0x30
	mwswOffHaut     = 0x04
	mwswOffMilieu   = 0x10
	mwswOffBas      = 0x1C
	// The empty swatch's maps (ekur DEFAULT_GRADIENT, DEFAULT_NORMAL): a swatch with both draws
	// nothing (CommonLayer.disabled).
	degradeVide = 15173
	normaleVide = 10070
)

// SourcePoids : where a layer's weight comes from in a Forge style material's textures.
type SourcePoids uint8

const (
	poidsAucun SourcePoids = iota
	poidsMasque0R
	poidsMasque0V
	poidsMasque0B
	poidsMasque1R
	poidsMasque1V
	poidsMasque1B
	// poidsSalete : clamp(ASG.B + Salete - 1), the grime of infinite_masking_sorter.py.
	poidsSalete
)

// MasqueStyle : the mask a Forge style material's layers 2, 3, 4 read (R, G, B), composed from
// its Mask0, Mask1 and ASG textures (0 : absent), on UV1 like them: Ekur's Forge import makes UV1
// the active map, which the HIMS textures read, while the swatches read UV0
// (forge_map_operator.py, better_uv_scaling.py).
type MasqueStyle struct {
	Masque0, Masque1, ASG uint32
	Canaux                [3]SourcePoids
	Salete                float32
	// Decoupe : the mask's alpha is the opacity of a transparent base intention, the ASG's
	// alpha (Decoupe.AlphaSeul): the surface is cut where that alpha is low.
	Decoupe bool
}

// sourceZone : the weight of zone z (0 : base, drawn under the others).
var sourceZone = [zonesMax]SourcePoids{poidsAucun, poidsMasque0R, poidsMasque0V, poidsMasque0B, poidsMasque1R, poidsMasque1V, poidsMasque1B}

// blocRacine rend les entrees d'un FieldBlock declare a off de la racine de ti ; le count vit
// a +16 de la reference (tagBlockCountOffset).
func blocRacine(ti tagInfo, off, stride int) (abs, n, cible int, ok bool) {
	rb, err := ti.rootBlockIndex()
	if err != nil {
		return 0, 0, 0, false
	}
	rAbs, rSize := ti.blockAbs(rb)
	if rAbs < 0 || off+tagBlockCountOffset+4 > rSize {
		return 0, 0, 0, false
	}
	offs, targets, err := ti.rootBlockRefs()
	if err != nil {
		return 0, 0, 0, false
	}
	for i, o := range offs {
		if o != off {
			continue
		}
		n = u32(ti.tag, rAbs+off+tagBlockCountOffset)
		a, s := ti.blockAbs(targets[i])
		if a < 0 || n == 0 || s != n*stride || a+s > len(ti.tag) {
			return 0, 0, 0, false
		}
		return a, n, targets[i], true
	}
	return 0, 0, 0, false
}

// blocEmboite rend les entrees d'un FieldBlock a champ dans l'entree de parent (bloc dont le
// debut est parentAbs) ; son index de bloc vient de la table des structures (sousBlocsParOffset,
// cles relatives au debut du bloc parent).
func blocEmboite(ti tagInfo, parent, parentAbs, rec, champ, stride int) (abs, n, cible int, ok bool) {
	if rec+champ+tagBlockCountOffset+4 > len(ti.tag) {
		return 0, 0, 0, false
	}
	nCount := u32(ti.tag, rec+champ+tagBlockCountOffset)
	if nCount == 0 {
		return 0, 0, 0, false
	}
	bloc, ok := ti.sousBlocsParOffset(parent)[rec-parentAbs+champ]
	if !ok {
		return 0, 0, 0, false
	}
	a, s := ti.blockAbs(bloc)
	if a < 0 || s != nCount*stride || a+s > len(ti.tag) {
		return 0, 0, 0, false
	}
	return a, nCount, bloc, true
}

// coucheRegion : a style region's layer, its palette name and its rank in the region.
type coucheRegion struct {
	nom  uint32
	rang int
}

// regionStyle : a style region's layers by intention (the region's conversion list names layer
// i; without it, the layer's own name), and its layer count.
type regionStyle struct {
	parIntention map[uint32]coucheRegion
	n            int
}

// styleResolu : the style a material draws: its palette, regions, scratch and grime; nomme when
// it is the style asked by name (resoutStyle's `nom`).
type styleResolu struct {
	palette        tagInfo
	regions        map[uint32]regionStyle
	quantiteRayure float32
	salete         uint32
	quantiteSalete float32
	nomme          bool
}

// rangStyle : the rank, in a stylelist's `nS` styles at `so`, of the style a material draws: the
// one named `nom` (0: none asked), else the one named « default », else the first (Ekur); nomme
// when it is the one named `nom`.
func rangStyle(tag []byte, so, nS int, nom uint32) (rang int, nomme bool) {
	defaut := -1
	for i := 0; i < nS; i++ {
		switch n := uint32(u32(tag, so+i*mwsyTailleStyle)); {
		case nom != 0 && n == nom:
			return i, true
		case n == styleDefaut && defaut < 0:
			defaut = i
		}
	}
	return max(defaut, 0), false
}

// resoutStyle lit le style du stylelist sid que dessine un materiau (rangStyle) : celui nomme
// `nom`, le style que la palette `rtmp` de l'objet donne a ses materiaux (styleDePalette ; 0 :
// aucun), sinon « default », sinon le premier.
func resoutStyle(sid, nom uint32, styles LecteurStyles) (styleResolu, bool) {
	var r styleResolu
	mt, ok := styles(sid)
	if !ok {
		return r, false
	}
	so, nS, cibleS, ok := blocRacine(mt, mwsyOffStyles, mwsyTailleStyle)
	if !ok {
		return r, false
	}
	i0, nomme := rangStyle(mt.tag, so, nS, nom)
	r.nomme = nomme
	st := so + i0*mwsyTailleStyle
	if r.palette, ok = styles(uint32(u32(mt.tag, st+mwsyOffPalette))); !ok {
		return r, false
	}
	r.quantiteRayure = f32limite(mt.tag, st+mwsyOffRayure)
	r.salete = uint32(u32(mt.tag, st+mwsyOffSalete))
	r.quantiteSalete = f32limite(mt.tag, st+mwsyOffQuantite)
	conversions := map[uint32][]uint32{}
	if qo, nQ, cibleQ, ok := blocRacine(mt, mwsyOffRegions, mwsyTailleRegion); ok {
		for i := 0; i < nQ; i++ {
			qe := qo + i*mwsyTailleRegion
			io, ni, _, _ := blocEmboite(mt, cibleQ, qo, qe, mwsyOffIntentions, 4)
			for k := 0; k < ni; k++ {
				conversions[uint32(u32(mt.tag, qe))] = append(conversions[uint32(u32(mt.tag, qe))], uint32(u32(mt.tag, io+k*4)))
			}
		}
	}
	r.regions = map[uint32]regionStyle{}
	ro, nR, cibleR, ok := blocEmboite(mt, cibleS, so, st, mwsyOffRegionsS, mwsyTailleStyleR)
	if !ok {
		return r, true
	}
	for i := 0; i < nR; i++ {
		re := ro + i*mwsyTailleStyleR
		nom := uint32(u32(mt.tag, re))
		reg := regionStyle{parIntention: map[uint32]coucheRegion{}}
		if lo, nL, _, ok := blocEmboite(mt, cibleR, ro, re, mwsyOffCouches, mwsyTailleCouche); ok {
			reg.n = nL
			conv := conversions[nom]
			for l := 0; l < nL; l++ {
				c := coucheRegion{nom: uint32(u32(mt.tag, lo+l*mwsyTailleCouche+mwsyOffNomCouche)), rang: l}
				cle := c.nom
				if l < len(conv) {
					cle = conv[l]
				}
				reg.parIntention[cle] = c
			}
		}
		r.regions[nom] = reg
	}
	return r, true
}

// zone rend la couche de region qui peint l'intention de la zone z (ekur get_intention) : celle
// de la region du materiau, sinon de la region commune ; sinon, les styles de materiau etant de
// l'« ancien systeme » d'ekur (reference `{id}_{nom}`), la couche de meme rang de la region du
// materiau. Les intentions globales (cogl 680672300) n'y ajoutent rien : MEASURED (fo09_academy),
// la base et les six intentions de masque y pointent l'echantillon vide (degradeVide,
// normaleVide), qu'ekur desactive.
func (r styleResolu) zone(region uint32, intention uint32, z int) (coucheRegion, bool) {
	reg, aRegion := r.regions[region]
	if c, ok := reg.parIntention[intention]; aRegion && ok {
		return c, true
	}
	if c, ok := r.regions[regionToutes].parIntention[intention]; ok {
		return c, true
	}
	if aRegion {
		for _, c := range reg.parIntention {
			if c.rang == z {
				return c, true
			}
		}
	}
	return coucheRegion{}, false
}

// entreePalette rend l'entree de palette nommee nom : son echantillon, sa couleur et ses
// parametres d'emission (emissive_intensity a +0x28, emissive_amount a +0x2C).
func (r styleResolu) entreePalette(nom uint32) (ech, couleur uint32, emIntensite, emQuantite float32, ok bool) {
	po, nP, _, ok := blocRacine(r.palette, mwplOffSwatches, mwplTailleSwatch)
	if !ok {
		return 0, 0, 0, 0, false
	}
	for i := 0; i < nP; i++ {
		pe := po + i*mwplTailleSwatch
		if uint32(u32(r.palette.tag, pe)) == nom {
			return uint32(u32(r.palette.tag, pe+mwplOffSwatch)),
				uint32(u32(r.palette.tag, pe+mwplOffCouleur)),
				f32limite(r.palette.tag, pe+mwplOffEmissifIntensite),
				f32limite(r.palette.tag, pe+mwplOffEmissifQuantite),
				true
		}
	}
	return 0, 0, 0, 0, false
}

// echantillon rend l'entree de palette nommee nom : son echantillon et sa couleur.
func (r styleResolu) echantillon(nom uint32) (ech, couleur uint32, ok bool) {
	ech, couleur, _, _, ok = r.entreePalette(nom)
	return ech, couleur, ok
}

// nomsEmissifSlot (LOCAL-CHANGE (infinite-theater-3d)): murmur3 hashes (mapvar.LabelHash) of
// `slot_0_emissive_intensity` .. `slot_6_emissive_intensity`, the per-zone emission parameters
// declared by emissive coated shaders (e.g. shdv 0x078dc2bf, 0xa19abdad; 25 shdv install-wide).
var nomsEmissifSlot = [zonesMax]uint32{
	0x09bf31ea, // slot_0_emissive_intensity
	0x5796e3d4, // slot_1_emissive_intensity
	0x87464d97, // slot_2_emissive_intensity
	0x70cd42f7, // slot_3_emissive_intensity
	0xb09e5996, // slot_4_emissive_intensity
	0xad5df23d, // slot_5_emissive_intensity
	0x547c561a, // slot_6_emissive_intensity
}

// shaderDeclareEmissifSlot reports whether shaderParams declares at least one
// `slot_k_emissive_intensity` parameter.
func shaderDeclareEmissifSlot(shaderParams ParametresShader) bool {
	for _, h := range nomsEmissifSlot {
		if _, ok := shaderParams[h]; ok {
			return true
		}
	}
	return false
}

// emissifStyle (LOCAL-CHANGE (infinite-theater-3d)): resolves self-illumination carried by a
// coated material's style_info (mwsy -> mwpl -> mwsw) ONLY when the material's referenced shader
// declares `slot_k_emissive_intensity` for the emitting zone (DXIL shbc 20a7e4f9 of shdv
// 0x078dc2bf). Non-emissive coated shaders such as 0x4dac018a / 0xa12c98fe declare none of these
// parameters and write zero emission; no tag data links them to an emissive shader permutation.
func emissifStyle(ti tagInfo, rAbs, abs, size int, styles LecteurStyles, p parametresStyle, shaderParams ParametresShader) *Emissif {
	if !shaderDeclareEmissifSlot(shaderParams) {
		return nil
	}
	n := u32(ti.tag, rAbs+styleOffRef+tagBlockCountOffset)
	if n == 0 || size != n*styleTaille || abs+size > len(ti.tag) {
		return nil
	}
	e := abs
	sid := uint32(u32(ti.tag, e+styleOffStyle))
	region := uint32(u32(ti.tag, e+styleOffRegion))
	if sid == 0 {
		return nil
	}
	nZones := map[byte]int{0: 1, 1: 4, 2: 7}[ti.tag[e+styleOffSupportees]]
	if nZones == 0 {
		return nil
	}
	st, ok := resoutStyle(sid, 0, styles)
	if !ok {
		return nil
	}
	if reg, ok := st.regions[region]; ok && reg.n > nZones {
		nZones = min(reg.n, zonesMax)
	}
	type zoneEmissive struct {
		couleur [3]float32
		force   float32
		bitmap  uint32
		canal   uint8
	}
	var cands []zoneEmissive
	for z := 0; z < nZones; z++ {
		if _, ok := shaderParams[nomsEmissifSlot[z]]; !ok {
			continue
		}
		var bmp uint32
		var canal uint8
		switch {
		case z >= 1 && z <= 3:
			if p.masque0 == 0 {
				continue
			}
			bmp, canal = p.masque0, MasqueCanalR<<(z-1)
		case z >= 4 && z <= 6:
			if p.masque1 == 0 {
				continue
			}
			bmp, canal = p.masque1, MasqueCanalR<<(z-4)
		}
		c, ok := st.zone(region, uint32(u32(ti.tag, e+styleOffIntention+4*z)), z)
		if !ok {
			continue
		}
		ech, couleur, emInt, emAmt, ok := st.entreePalette(c.nom)
		if !ok {
			continue
		}
		force := emInt * emAmt
		if !(force > 0) || math.IsInf(float64(force), 0) {
			continue
		}
		k, ok := echantillonBrut(styles, ech, couleur)
		if !ok {
			continue
		}
		col := k.Haut
		if max(col[0], col[1], col[2]) <= 0 {
			col = k.Milieu
		}
		if max(col[0], col[1], col[2]) <= 0 {
			col = k.Bas
		}
		if max(col[0], col[1], col[2]) <= 0 {
			continue
		}
		cands = append(cands, zoneEmissive{couleur: col, force: force, bitmap: bmp, canal: canal})
	}
	if len(cands) == 0 {
		return nil
	}
	best := cands[0]
	bestScore := best.force * max(best.couleur[0], best.couleur[1], best.couleur[2])
	for _, cand := range cands[1:] {
		if score := cand.force * max(cand.couleur[0], cand.couleur[1], cand.couleur[2]); score > bestScore {
			best, bestScore = cand, score
		}
	}
	// When multiple zones on the same mask texture share the same color and force (e.g. zones 5
	// and 6 on Mask1 G|B), combine their channel bits into one greyscale mask.
	canal := best.canal
	if best.bitmap != 0 {
		for _, cand := range cands {
			if cand.bitmap == best.bitmap && cand.couleur == best.couleur && cand.force == best.force {
				canal |= cand.canal
			}
		}
	}
	return &Emissif{
		Couleur:     best.couleur,
		Force:       best.force,
		Bitmap:      best.bitmap,
		CanalMasque: canal,
	}
}

// nomsMelangeCouleurSlot (LOCAL-CHANGE (infinite-theater-3d)): murmur3 hashes of
// `slot_0_color_blend` .. `slot_6_color_blend` (shbc dc0f2c8a L1184, L1296, ...).
var nomsMelangeCouleurSlot = [zonesMax]uint32{
	uint32(mapvar.LabelHash("slot_0_color_blend")),
	uint32(mapvar.LabelHash("slot_1_color_blend")),
	uint32(mapvar.LabelHash("slot_2_color_blend")),
	uint32(mapvar.LabelHash("slot_3_color_blend")),
	uint32(mapvar.LabelHash("slot_4_color_blend")),
	uint32(mapvar.LabelHash("slot_5_color_blend")),
	uint32(mapvar.LabelHash("slot_6_color_blend")),
}

const (
	nomScratchClip = 0x6287d340 // scratch_clip (shbc dc0f2c8a L1104)
	nomGrungeClip  = 0xcb00c93f // grunge_clip  (shbc dc0f2c8a L2170)
)

// echantillonSurface (LOCAL-CHANGE (infinite-theater-3d)): reads a `mwsw` swatch + color variant
// into a ZoneSurface (top/mid/bottom linear RGB, gradient bitmap & UV scale, roughness white/black,
// metallic, scratch color/roughness/metallic). Returns false when disabled or unreadable.
func echantillonSurface(styles LecteurStyles, ech, couleur uint32) (ZoneSurface, bool) {
	wt, ok := styles(ech)
	if !ok {
		return ZoneSurface{}, false
	}
	rb, err := wt.rootBlockIndex()
	if err != nil {
		return ZoneSurface{}, false
	}
	ra, rs := wt.blockAbs(rb)
	if ra < 0 || rs < 0xA8 || ra+rs > len(wt.tag) {
		return ZoneSurface{}, false
	}
	degrade := uint32(u32(wt.tag, ra+mwswOffDegrade))
	normale := uint32(u32(wt.tag, ra+mwswOffNormale))
	if degrade == 0 || (degrade == degradeVide && normale == normaleVide) {
		return ZoneSurface{}, false
	}
	vo, nV, _, ok := blocRacine(wt, mwswOffVariants, mwswTailleVar)
	if !ok {
		return ZoneSurface{}, false
	}
	ve := -1
	for k := 0; k < nV; k++ {
		if uint32(u32(wt.tag, vo+k*mwswTailleVar)) == couleur {
			ve = vo + k*mwswTailleVar
			break
		}
	}
	if ve < 0 {
		return ZoneSurface{}, false
	}
	tr := transfoEchantillon(wt.tag, ra+mwswOffTransfo)
	return ZoneSurface{
		Actif:          true,
		MelangeCouleur: true,
		Degrade:        degrade,
		Echelle:        tr.Echelle,
		Haut:           rgb32(wt.tag, ve+mwswOffHaut),
		Milieu:         rgb32(wt.tag, ve+mwswOffMilieu),
		Bas:            rgb32(wt.tag, ve+mwswOffBas),
		RugBlanc:       f32limite(wt.tag, ra+mwswOffRugW),
		RugNoir:        f32limite(wt.tag, ra+mwswOffRugN),
		Metal:          f32limite(wt.tag, ra+mwswOffMetal),
		RayureCouleur:  rgb32(wt.tag, ra+mwswOffRayureCouleur),
		RayureRug:      f32limite(wt.tag, ra+mwswOffRayureRug),
		RayureMetal:    f32limite(wt.tag, ra+mwswOffRayureMetal),
	}, true
}

// revetementStyle (LOCAL-CHANGE (infinite-theater-3d)): resolves a hard-surface material's
// `style_info` (`mwsy -> mwpl -> mwsw`) into a RevetementSurface for `glb_surface.go`. Returns nil
// when the style is unreadable or activates no coating zone.
func revetementStyle(ti tagInfo, rAbs, abs, size int, styles LecteurStyles, p parametresStyle, shaderParams ParametresShader, pp postprocessLu) *RevetementSurface {
	n := u32(ti.tag, rAbs+styleOffRef+tagBlockCountOffset)
	if n == 0 || size != n*styleTaille || abs+size > len(ti.tag) {
		return nil
	}
	e := abs
	sid := uint32(u32(ti.tag, e+styleOffStyle))
	region := uint32(u32(ti.tag, e+styleOffRegion))
	if sid == 0 {
		return nil
	}
	nZones := map[byte]int{0: 1, 1: 4, 2: 7}[ti.tag[e+styleOffSupportees]]
	if nZones == 0 {
		return nil
	}
	st, ok := resoutStyle(sid, 0, styles)
	if !ok {
		return nil
	}
	if reg, ok := st.regions[region]; ok && reg.n > nZones {
		nZones = min(reg.n, zonesMax)
	}
	dens := p.densite
	if dens[0] <= 0 || dens[1] <= 0 {
		dens = [2]float32{1, 1}
	}
	rev := &RevetementSurface{
		Densite:    dens,
		RayureAmt:  st.quantiteRayure,
		RayureClip: 255,
		SaleteAmt:  st.quantiteSalete,
		SaleteClip: 255,
	}
	c := lecteurConstantes(pp.constantes)
	if o, ok := octetParam(shaderParams, nomScratchClip); ok && o+4 <= len(pp.constantes) {
		if v := c.f(o); v > 0 {
			rev.RayureClip = v
		}
	}
	if o, ok := octetParam(shaderParams, nomGrungeClip); ok && o+4 <= len(pp.constantes) {
		if v := c.f(o); v > 0 {
			rev.SaleteClip = v
		}
	}
	actif := false
	for z := 0; z < nZones; z++ {
		cr, ok := st.zone(region, uint32(u32(ti.tag, e+styleOffIntention+4*z)), z)
		if !ok {
			continue
		}
		ech, col, ok := st.echantillon(cr.nom)
		if !ok {
			continue
		}
		zs, ok := echantillonSurface(styles, ech, col)
		if !ok {
			continue
		}
		if o, ok := octetParam(shaderParams, nomsMelangeCouleurSlot[z]); ok && o+4 <= len(pp.constantes) {
			zs.MelangeCouleur = u32(pp.constantes, o) != 0
		}
		rev.Zones[z] = zs
		actif = true
	}
	if !actif {
		return nil
	}
	if st.quantiteSalete > 0 {
		if ech, col, ok := st.echantillon(st.salete); ok {
			if zs, ok := echantillonSurface(styles, ech, col); ok {
				rev.Salete = zs
			}
		}
	}
	return rev
}

// couchesStyle lit l'entree style_info du bloc (abs, size) du tag de materiau et rend ses
// couches (nil quand le materiau ne porte pas de style lisible ou aucune zone allumee), pour
// une base transparente sur un ASG sa decoupe, et ses zones (nil sans style lisible). rAbs est le debut du bloc racine du materiau
// (le count du style_info y est, a styleOffRef+16).
func couchesStyle(ti tagInfo, rAbs, abs, size int, styles LecteurStyles, p parametresStyle) (*Couches, *Decoupe, *ZonesStyle) {
	zs, _ := zonesStyleInfo(ti, rAbs, abs, size, styles, p, 0)
	if zs == nil {
		return nil, nil, nil
	}
	var d *Decoupe
	c := zs.couches(nil)
	if zs.decoupe && c != nil { // the cut is drawn by the layers' composed mask only
		d = &Decoupe{Bitmap: p.asg, Echelle: [2]float32{1, 1}, Puissance: 1, Seuil: 0.5, AlphaSeul: true}
	}
	return c, d, zs
}

// zonesStyleInfo lit les zones de l'entree style_info (abs, size) du materiau dans le style de son
// stylelist que designe `nom` (resoutStyle) ; nil sans style lisible ; nomme quand le stylelist
// porte le style `nom`.
func zonesStyleInfo(ti tagInfo, rAbs, abs, size int, styles LecteurStyles, p parametresStyle, nom uint32) (*ZonesStyle, bool) {
	n := u32(ti.tag, rAbs+styleOffRef+tagBlockCountOffset)
	if n == 0 || size != n*styleTaille || abs+size > len(ti.tag) {
		return nil, false
	}
	e := abs
	sid := uint32(u32(ti.tag, e+styleOffStyle))
	region := uint32(u32(ti.tag, e+styleOffRegion))
	if sid == 0 {
		return nil, false
	}
	nZones := map[byte]int{0: 1, 1: 4, 2: 7}[ti.tag[e+styleOffSupportees]]
	if nZones == 0 {
		return nil, false
	}
	st, ok := resoutStyle(sid, nom, styles)
	if !ok {
		return nil, false
	}
	// Ekur: a region with more layers than the shader supports draws as many zones as it has.
	if reg, ok := st.regions[region]; ok && reg.n > nZones {
		nZones = min(reg.n, zonesMax)
	}
	zs := &ZonesStyle{params: p}
	for z := 0; z < nZones; z++ {
		src := sourceZone[z]
		if (src >= poidsMasque0R && src <= poidsMasque0B && p.masque0 == 0) || (src >= poidsMasque1R && src <= poidsMasque1B && p.masque1 == 0) {
			continue // no mask texture: the zone's weight is 0, whatever paints it
		}
		zn := zoneStyle{numero: z, source: src}
		if c, ok := st.zone(region, uint32(u32(ti.tag, e+styleOffIntention+4*z)), z); ok {
			if ech, couleur, ok := st.echantillon(c.nom); ok {
				if k, ok := echantillonBrut(styles, ech, couleur); ok {
					zn.k = &k
				}
			}
		}
		zs.zones = append(zs.zones, zn)
	}
	if st.quantiteSalete > 0 {
		if ech, couleur, ok := st.echantillon(st.salete); ok {
			if k, ok := echantillonBrut(styles, ech, couleur); ok {
				zs.salete, zs.quantiteSalete = &k, st.quantiteSalete
			}
		}
	}
	if intentionsTransparentes[int32(u32(ti.tag, e+styleOffIntention))] && p.asg != 0 {
		zs.decoupe = true
	}
	return zs, st.nomme
}

// ZonesStyle : a Forge style material's zones as its style paints them (zoneStyle), its grime,
// and the textures it lays them with. An object's own Forge style (StyleForge) repaints them.
type ZonesStyle struct {
	zones          []zoneStyle
	salete         *Couche
	quantiteSalete float32
	params         parametresStyle
	// decoupe : the material is cut by its ASG's alpha, which the composed mask carries.
	decoupe bool
}

// zoneStyle : zone `numero` (0: base), the swatch its style paints (nil: off) and its weight.
type zoneStyle struct {
	numero int
	k      *Couche
	source SourcePoids
}

// unie : a style layer k as the zone draws it. A flat layer (coucheUnie, no bitmap) takes the
// maps of the zone's own swatch `propre`, else of the material's first lit zone, with its single
// color on all three gradient stops; without any swatch to lend maps it draws nothing (nil).
func (zs *ZonesStyle) unie(k, propre *Couche) *Couche {
	if k == nil || k.Bitmap != 0 {
		return k
	}
	preteur := propre
	for _, z := range zs.zones {
		if preteur != nil {
			break
		}
		preteur = z.k
	}
	if preteur == nil {
		return nil
	}
	u := *preteur
	u.Haut, u.Milieu, u.Bas = k.Haut, k.Milieu, k.Bas
	return &u
}

// premiereZone : the number of the material's first lit zone, the one an object's Forge style
// layer 1 paints; 0 when no zone is lit. MEASURED (Fortress, dea65712): every material whose base
// zone is unlit is a Forge cloth or decal plane (shader 0x7705398e, Mask0 R = its ASG cut
// silhouette, Mask0 G empty: the banners, moss and stain planes), and its styles name only their
// first layer; the team banners are solid red or blue in game, which the style's first layer on
// the base zone hid under the material's own Mask0 R swatch.
func (zs *ZonesStyle) premiereZone() int {
	for _, z := range zs.zones {
		if z.k != nil {
			return z.numero
		}
	}
	return 0
}

// couches emits the layers the zones draw, repainted by s (nil: the material's own style): the
// first zone lit covers the surface; the next ones, then the grime, are laid over it by the mask,
// three at most (the viewer composes four layers). nil when no zone is lit.
//
// The style's layers start at the material's first lit zone (premiereZone): a material whose base
// zone draws nothing (Forge's cloth and decal planes, base swatch empty, their surface on Mask0 R)
// takes the style's first layer on that zone, not on the empty base.
func (zs *ZonesStyle) couches(s *StyleForge) *Couches {
	type allumee struct {
		k      Couche
		source SourcePoids
	}
	var lues []allumee
	decalage := zs.premiereZone()
	for _, z := range zs.zones {
		k := z.k
		if r := z.numero - decalage; s != nil && r >= 0 && r < len(s.Zones) && s.Zones[r] != nil {
			k = zs.unie(s.Zones[r], z.k)
		}
		if k != nil {
			lues = append(lues, allumee{zs.params.adapte(*k), z.source})
		}
	}
	salete, quantite := zs.salete, zs.quantiteSalete
	if s != nil {
		salete, quantite = s.Salete, s.QuantiteSalete
	}
	if salete != nil && quantite > 0 && zs.params.asg != 0 {
		// The grime's relief is not a swatch normal: the game lerps the chain toward the ASG's
		// own gradient by the grime weight (6020912e L2441-2444, the gradient not drawn), so the
		// grime layer lerps toward flat.
		g := zs.params.adapte(*salete)
		g.Normale, g.MelangeNormale, g.IntensiteNormale = 0, 0, 0
		lues = append(lues, allumee{g, poidsSalete})
	}
	if len(lues) == 0 {
		return nil
	}
	// The swatches' UV0 follows the object's stretch (Couches.EtirementObjet): both traced Forge
	// style materials (99b22c67 on 7705398e, c4c0d124 on db8cbebb) carry uvScaleOption0 0 and
	// slot_k_forge_uv_mod_method 0 in their constants, the scaled mode.
	c := &Couches{JeuUV: jeuUVDiffus, EtirementObjet: true, NormaleBase: zs.params.normale}
	ms := MasqueStyle{Masque0: zs.params.masque0, Masque1: zs.params.masque1, ASG: zs.params.asg, Salete: quantite}
	for i, z := range lues[:min(len(lues), 4)] {
		k := z.k
		if i > 0 {
			ms.Canaux[i-1] = z.source
			k.Rang = i
		}
		c.Couches = append(c.Couches, k)
	}
	if len(c.Couches) > 1 || zs.decoupe {
		c.Style = &ms
	}
	return c
}

// adapte lays a swatch's layer on the material: its maps scaled by the texel density, its own
// detail normal kept on the layers' coordinates (the game's slot_k_normal_map, read raw at the
// slot's UV times slot_k_normal_map_texture_transform: db8cbebb pixel program 6020912e L1343,
// L1657) and stacked additively over the layers below (slot_k_normal_blend, 1 on slots 1 to 3 of
// both traced templates, L1699-1708; the base layer starts the chain), and the ASG's ambient
// occlusion (hims.py multiplies the color by its red). The material's own normal map is not a
// layer's: it is added once over the chain (Couches.NormaleBase).
func (p parametresStyle) adapte(k Couche) Couche {
	for i := range 2 {
		k.Transfo.Echelle[i] *= p.densite[i]
		k.TransfoNormale.Echelle[i] *= p.densite[i]
	}
	k.NormaleObjet = false
	k.MelangeNormale = 1
	if k.Normale != 0 {
		k.IntensiteNormale = 1
	}
	if p.asg != 0 {
		k.Controle, k.TransfoControle, k.ControleASG = p.asg, transfoNeutre, true
	}
	return k
}

// echantillonBrut lit le tag mwsw et rend la couche d'une zone, avant le materiau (adapte) :
// carte de degrade et sa transformation, couleurs du variant `couleur`, normale de detail,
// matiere ; false quand ekur l'eteint (variant absent, echantillon vide) ou que l'echantillon est
// illisible.
func echantillonBrut(styles LecteurStyles, ech, couleur uint32) (Couche, bool) {
	wt, ok := styles(ech)
	if !ok {
		return Couche{}, false
	}
	rb, err := wt.rootBlockIndex()
	if err != nil {
		return Couche{}, false
	}
	ra, rs := wt.blockAbs(rb)
	if ra < 0 || rs < 0xA8 || ra+rs > len(wt.tag) {
		return Couche{}, false
	}
	degrade := uint32(u32(wt.tag, ra+mwswOffDegrade))
	normale := uint32(u32(wt.tag, ra+mwswOffNormale))
	if degrade == 0 || (degrade == degradeVide && normale == normaleVide) {
		return Couche{}, false
	}
	vo, nV, _, ok := blocRacine(wt, mwswOffVariants, mwswTailleVar)
	if !ok {
		return Couche{}, false
	}
	ve := -1
	for k := 0; k < nV; k++ {
		if uint32(u32(wt.tag, vo+k*mwswTailleVar)) == couleur {
			ve = vo + k*mwswTailleVar
			break
		}
	}
	if ve < 0 {
		return Couche{}, false // ekur: a palette color the swatch does not carry disables the zone
	}
	// The swatch's gradient map is not a color: its red channel is the index into the variant's
	// bottom / middle / top colors (Ekur, addon/src/nodes/layer.py: Gradient Map -> Separate
	// Color -> R is "Gradient Out", B feeds roughness). Painted as a color map, it drew the
	// map itself (the lime and cyan mottling of every layered Forge surface).
	k := Couche{
		Sorte:       CoucheDegrade,
		IndiceRouge: true,
		Bitmap:      degrade,
		Transfo:     transfoEchantillon(wt.tag, ra+mwswOffTransfo),
		Opacite:     1,
		Haut:        rgb32(wt.tag, ve+mwswOffHaut),
		Milieu:      rgb32(wt.tag, ve+mwswOffMilieu),
		Bas:         rgb32(wt.tag, ve+mwswOffBas),
	}
	if normale != 0 && normale != normaleVide {
		k.Normale, k.TransfoNormale = normale, transfoEchantillon(wt.tag, ra+mwswOffTransfoN)
	}
	k.Matiere = &MatiereCouche{
		Blanc: f32limite(wt.tag, ra+mwswOffRugW),
		Noir:  f32limite(wt.tag, ra+mwswOffRugN),
		Metal: f32limite(wt.tag, ra+mwswOffMetal),
	}
	return k, true
}

// transfoEchantillon : the swatch's transform at o (better_uv_scaling.py scales it by the texel
// density, adapte); a zero component counts as 1.
func transfoEchantillon(b []byte, o int) Transfo {
	t := transfoNeutre
	for i := range 2 {
		if s := f32limite(b, o+4*i); s != 0 {
			t.Echelle[i] = s
		}
	}
	return t
}

// rgb32 lit une couleur de trois float32, bornee a [0, 1].
func rgb32(b []byte, o int) [3]float32 {
	var out [3]float32
	for i := range out {
		out[i] = min(max(f32limite(b, o+4*i), 0), 1)
	}
	return out
}

// f32limite lit un float32 ; hors bornes ou non fini, zéro.
func f32limite(b []byte, o int) float32 {
	if o < 0 || o+4 > len(b) {
		return 0
	}
	v := math.Float32frombits(binary.LittleEndian.Uint32(b[o:]))
	if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
		return 0
	}
	return v
}
