// Package himap — couches_noms.go : les couches d'un shader de niveau, lues par les NOMS de ses
// parametres.
//
// Le materiau (`mat `) ne porte que des valeurs : des textures rangees par emplacement et un
// tableau de constantes. Le shader (`shdv`) qu'il reference declare ses parametres : un nom
// (hache), un type et un octet dans ce tableau ; pour une texture, cet octet est son emplacement.
// Les shaders de niveau sont generes d'un meme gabarit : la couleur de la couche 2 porte le meme
// nom dans tous, quel que soit son octet. Les noms ci-dessous ont ete releves sur les shaders
// dont ekur connait la disposition, ou ils tombent tous sur l'octet attendu.
//
// La transformation de coordonnees d'une texture ne vient pas d'un parametre : l'entree de la
// texture dans le postprocess nomme son registre (16 o : echelle x, y, decalage x, y).
package himap

// LOCAL-CHANGE: user-visible strings translated to English.

import (
	"fmt"
	"slices"
)

// GroupeShader : le groupe de tag des shaders de materiau.
const GroupeShader = "shdv"

const (
	shdvChampParametres = 0x2c
	shdvStrideParametre = 0x9c
	shdvParamOffNom     = 0x00
	shdvParamOffOctet   = 0x94
	tailleRegistre      = 16
	// nomMasqueMacro : l'emplacement du masque macro (vert : couche 2, bleu : 3, alpha : 4).
	nomMasqueMacro = 0xcfcbadae
)

// ParametresShader : l'octet de chaque parametre d'un shader, par nom hache.
type ParametresShader map[uint32]int

// nomsCouche : les noms des parametres d'une couche. `couleur` fait une couche `rohm`, `paquet`
// une couche `nnhg` (sa carte porte la normale et le degrade), `controle` seul une couche `rohg`
// (sa carte porte le degrade). Zero : nom non releve.
type nomsCouche struct {
	couleur, controle, normale, paquet uint32
	teinte, haut, milieu, bas          uint32
	opacite, intensiteNormale          uint32
	melange, melangeNormale            uint32
	// indiceRouge : pour une couche degrade, l'indice est le rouge de la carte de controle, pas
	// son alpha (shaders de vegetation : alpha constant, degrade porte en rouge).
	indiceRouge bool
	// indiceVert (LOCAL-CHANGE (infinite-theater-3d, onyx)) : the gradient index is the control
	// map's green, its red the roughness (Couche.IndiceVert).
	indiceVert bool
	// exigeCouleurs (LOCAL-CHANGE (infinite-theater-3d)) : the form applies only when the shader
	// declares its top color. Its control slot is shared with the `surface_*` family, whose
	// shaders without a color map would otherwise read as a black gradient.
	exigeCouleurs bool
	// LOCAL-CHANGE: fallback normal for foliage atlas shaders.
	autreNormale uint32
}

// nomsCouches : couches 1 a 4. La premiere n'a ni opacite ni melange : elle couvre tout.
var nomsCouches = [4]nomsCouche{
	{couleur: 0xebbbce3b, controle: 0x49fdc1af, normale: 0x4b754b0a,
		teinte: 0x53baddf0, haut: 0x45fe7d90, milieu: 0x5272a790, bas: 0xcf7592b5, intensiteNormale: 0x47d33e47},
	{couleur: 0x1658b054, controle: 0x0a8bf561, normale: 0x332d6690,
		teinte: 0xf1e7a002, haut: 0x3dfb6756, milieu: 0xcc9ff14e, bas: 0x4f9d5a71,
		opacite: 0x54c818bf, intensiteNormale: 0x0d56658c, melange: 0x586c6957, melangeNormale: 0xff2f1e87},
	{couleur: 0x0cb63c48, controle: 0x416e176b, normale: 0xfb908ccc, paquet: 0x62de5bb4,
		teinte: 0x4cca90e4, haut: 0x85bddf0e, milieu: 0xccd1b28d, bas: 0xe14a260c,
		opacite: 0x7ae3dd24, intensiteNormale: 0xa5b351b9, melange: 0x9bd27baf, melangeNormale: 0xa6188c3c},
	{couleur: 0xfeca70dc, controle: 0x8be09a25, normale: 0x415276ee, paquet: 0xba7d759c,
		teinte: 0x59658921, haut: 0x1888aaa0, milieu: 0x23a074e4, bas: 0x241609a5,
		opacite: 0x29a9a5a1, intensiteNormale: 0x5226be68, melange: 0x83f6ca94, melangeNormale: 0xa357229f},
}

// nomsSurfaces : les shaders a UNE surface, hors du gabarit des couches de niveau, lus sur le 1er
// jeu de coordonnees (le seul que portent leurs maillages). Un nom est le murmur3 de son texte :
// le texte est donne quand il est connu ; sinon le parametre a ete reconnu au format de la
// texture qu'il lie (normale BC5 signee ; controle BC7, occlusion en vert, alpha du degrade).
var nomsSurfaces = []nomsCouche{
	// `base_*` : un degrade choisi par l'alpha de la carte de controle (`rohg`).
	{controle: 0xf925b13f, normale: 0x87794a55,
		haut: 0x17986f67, milieu: 0x997879ce, bas: 0x9e4aff11, // base_top_color, base_mid_color, base_bottom_color
		intensiteNormale: 0xbfd10cd8}, // base_normal_intensity
	// `surface_*` : une carte de couleur teintee.
	{couleur: 0x9d92f94d, teinte: 0xf6746e7b, // surface_color_map_texture, surface_color_tint
		normale: 0xd014dac9, controle: 0x255bb2ea},
	// Une carte de couleur sans teinte (feuille de motifs), meme normale et meme controle.
	{couleur: 0x82303557, normale: 0xd014dac9, controle: 0x255bb2ea},
	// Atlas de feuillage : couleur et normale reconnus au contenu des textures liees.
	// LOCAL-CHANGE (infinite-theater-3d, onyx): and the color's tint, surface_color_tint
	// (0xf6746e7b). These shaders (Forge foliage c248dbc8, 26d9cfc7) declare surface_color_map_texture
	// (0x9d92f94d) as a bitmap entry whose register is its texture INDEX, not its slot byte, so the
	// `surface_*` form above never matches them and this alias (0xca775400, the slot byte) does. Their
	// pixel programs multiply the color sample by surface_color_tint (c248dbc8 program 6ed7f4fd:
	// register 14 .yzw; 26d9cfc7 program dd4b22d5: register 13 .yzw); without it Solitude's yellow
	// hanging roots (mat 7ee742a2, tint 0.776 0.651 0.296) drew white-gray.
	{couleur: 0xca775400, teinte: 0xf6746e7b, normale: 0x0d66c9ce, autreNormale: 0xd014dac9}, // LOCAL-CHANGE: Library foliage normal fallback
	// Structure Forge : base_color_map_texture, base_normal_map_texture, base_normal_intensity.
	// LOCAL-CHANGE (infinite-theater-3d, onyx), ported from infinite-library 23488a2: this entry
	// read 0xc8ddb4d2, which is base_emissive_detail_map_texture (the emissive detail mask
	// emissif.go reads), not a base color; shaders fa04e237, 2779d6c4 and 14f680a0 declare the real
	// base_color_map_texture (0x57485dcd) and base_normal_map_texture (0x7fb4ec19).
	{couleur: 0x57485dcd, normale: 0x7fb4ec19, intensiteNormale: 0xbfd10cd8},
	// Atlas de panneaux : carte de couleur et normale de base.
	{couleur: 0xdaef076c, normale: 0x87794a55, intensiteNormale: 0xbfd10cd8},
	// LOCAL-CHANGE (infinite-theater-3d, 2026-11-21, ported from infinite-library 5959515): shader
	// family 0x20277774, 48 materials on Deadlock alone with no base-color map read. Measured on 3
	// materials (a8e6906b, 608362e2, 3d26a438): the same 9 registers carry a bound bitmap on all
	// three. 0x87794a55 already names the normal map of two surface forms above; 0xeadd04e2
	// (register 0, the shader's first texture) is read as the color map by the "first texture, no
	// teinte" convention of the other no-tint forms. The other bound registers (0x2a108c18,
	// 0xb2d98ab8, 0x7cb10307, 0xc077e7ba, 0x94086aeb, 0xe307641d, 0x783fc93e) are not named yet.
	// Before this entry the family's materials had no layers and no color map at all: a reader
	// gap, not a flat material in the game.
	// LOCAL-CHANGE (infinite-theater-3d, onyx): that entry read {couleur: 0xeadd04e2}, and
	// 0xeadd04e2 is an alias of register 0, macro_mask_map_texture (0x393121b3): the 48 materials
	// drew the macro mask's olive-brown as their albedo. The family is Breaker's frigate hull
	// template (d2905ea3) without layer 5 (infinite-library breaker-frigate-shader.md section 10,
	// CONFIRMED by identical $Globals names and alias hashes): its base is a 3-stop gradient on
	// base_control_map (alias 0xc077e7ba) indexed by GREEN, base_top/mid/bottom_color, normal
	// 0x87794a55. The section 6 overlays (edge wear, burnt, char, rust) are not read yet.
	{controle: 0xc077e7ba, normale: 0x87794a55, haut: 0x17986f67, milieu: 0x997879ce, bas: 0x9e4aff11, intensiteNormale: 0xbfd10cd8, indiceVert: true, exigeCouleurs: true},
	// LOCAL-CHANGE (infinite-theater-3d, onyx), ported from infinite-library 7129581: Deadlock's
	// (btb_drydock) Forge object families, whose shader ids live in pc/globals/forge (all 16 read
	// as shdv there). The color name is the parameter the family's shader declares at its first
	// bound register, measured as a varied albedo (1da60e05, 530cfe61, d0c4e00e, ba1313f2,
	// 2b9fc2ca); the normal is 0x87794a55, re-measured BC5 on these shaders.
	{couleur: 0xb08fc105, normale: 0x87794a55}, // shaders eeb3ba7b, 8446ea58
	{couleur: 0x8d570384, normale: 0x87794a55}, // shader 7fb123b3
	{couleur: 0xc9e584df, normale: 0x87794a55}, // shader d4e4e79d
	{couleur: 0x2299728d, normale: 0x87794a55}, // shader 2a05e731
	{couleur: 0x206ffbcc, normale: 0x87794a55}, // shader 90eea5f1
	// LOCAL-CHANGE (infinite-theater-3d, 2026-12-20): the entry {couleur: 0x03157fae} that stood
	// here ("shaders 8d3213b7, fd9cd8a5: register 40 a flat warm grey albedo 2dd8bc65") is gone:
	// 0x03157fae is waterLayer1_normal_texture_textureIndex (libtool hash), so it drew the water's
	// ripple normal map as color. Both shaders are the forward water template (eau.go shadersEau).
	// Vegetation et sol sans carte de couleur : un degrade choisi par le ROUGE de la carte de
	// controle (nom non resolu, reconnu a la texture liee ; mesure sur Aquarius, l'alpha est
	// constant et le rouge porte le degrade). Le shader declare aussi `surface_color_tint`, non lu.
	{controle: 0x33056de0, normale: 0x0d66c9ce, // -, surface_normal_map
		haut: 0x2427bd73, milieu: 0x4dd1036e, bas: 0x36d57828, // top_color, mid_color, bottom_color
		intensiteNormale: 0x09dad903, indiceRouge: true}, // surface_normal_intensity
	// LOCAL-CHANGE (infinite-theater-3d): terrain decorators (grass clumps, shaders bd7bb1c4 and
	// d313108e). No color map: a gradient (surface_color_top, _middle, _bottom) indexed by the
	// ALPHA of the control map at `surface_*`'s control slot, from the top at 0 (the channels:
	// couches_touffe.go, litTouffe; it read the red before, infinite-library
	// livefire-green-building.md section 2.2); the cutout is the alpha of `surface_normal_map`
	// (decoupe.go).
	{controle: nomControleTouffe, haut: 0x060b3ab4, milieu: 0xc09a725d, bas: 0x40853e37, exigeCouleurs: true},
}

// surfaceParNoms lit la surface d'un shader a une surface : la premiere forme de nomsSurfaces
// dont le materiau lie la texture principale ; nil sinon.
func surfaceParNoms(params ParametresShader, pp postprocessLu) *Couches {
	c := lecteurConstantes(pp.constantes)
	for _, n := range nomsSurfaces {
		if k, ok := n.lit(params, pp, c, true, true); ok {
			out := &Couches{JeuUV: jeuUVDiffus, Couches: []Couche{k}}
			// LOCAL-CHANGE (infinite-theater-3d, onyx): a clump's control map (couches_touffe.go).
			out.RugositeDistance = litTouffe(&out.Couches[0], n, params, c)
			return out
		}
	}
	return nil
}

// LitParametresShader lit les parametres declares d'un tag `shdv` deja decompresse.
func LitParametresShader(tag []byte) (ParametresShader, error) {
	for _, ti := range tagCandidates(tag) {
		offs, targets, err := ti.rootBlockRefs()
		if err != nil {
			continue
		}
		out := ParametresShader{}
		for i, o := range offs {
			if o != shdvChampParametres || targets[i] < 0 || targets[i] >= ti.dataBlocks {
				continue
			}
			abs, size := ti.blockAbs(targets[i])
			if abs < 0 || abs+size > len(tag) || size%shdvStrideParametre != 0 {
				return nil, fmt.Errorf("himap: %s: parameter block of %#x bytes", GroupeShader, size)
			}
			for k := 0; k < size; k += shdvStrideParametre {
				out[uint32(u32(tag, abs+k+shdvParamOffNom))] = int(u16(tag, abs+k+shdvParamOffOctet))
			}
		}
		return out, nil
	}
	return nil, fmt.Errorf("himap: unreadable tag %s", GroupeShader)
}

// shdvParamTypeBitmap : la valeur "bitmap" de l'enum "parameter type" d'efgeMaterialParameters.
// LOCAL-CHANGE (infinite-theater-3d, onyx), ported from infinite-library 2070804.
const shdvParamTypeBitmap = 0

// DefautsShader : le bitmap par defaut (GlobalID) de chaque parametre de type bitmap qu'un shader
// declare, par nom hache. LOCAL-CHANGE (infinite-theater-3d, onyx), ported from infinite-library
// 2070804 : 0 des 65 materiaux reels des familles 8819192e/24d83521/df91cdd3 ne lient
// detail_nnhg_map_texture a son registre ; le shader porte un bitmap par defaut dans son propre
// enregistrement de parametre (le meme "material parameters" qu'un `mat ` remplit).
type DefautsShader map[uint32]uint32

// LitDefautsShader lit, par readMaterialParams (materials.go), le bitmap par defaut de chaque
// parametre declare de type bitmap d'un `shdv`.
func LitDefautsShader(tag []byte) (DefautsShader, error) {
	for _, ti := range tagCandidates(tag) {
		root, err := ti.rootBlockIndex()
		if err != nil {
			continue
		}
		ps, err := readMaterialParams(ti, root, shdvLayout.fieldOff(efgeMaterialParameters.Name))
		if err != nil {
			return nil, err
		}
		out := DefautsShader{}
		for _, p := range ps {
			if p.Type == shdvParamTypeBitmap && p.Bitmap != 0 && p.Bitmap != nullGlobalID {
				out[p.Name] = p.Bitmap
			}
		}
		return out, nil
	}
	return nil, fmt.Errorf("himap: unreadable tag %s", GroupeShader)
}

// appliqueDefautsShader comble, dans les emplacements texture du postprocess `pp` (mute en place),
// le registre de chaque parametre bitmap que le materiau ne lie pas mais que son shader declare
// avec un bitmap par defaut : le defaut se comporte comme si le materiau l'avait lie lui-meme.
func appliqueDefautsShader(pp postprocessLu, params ParametresShader, defauts DefautsShader) {
	for nom, id := range defauts {
		o, ok := params[nom]
		if !ok {
			continue
		}
		if _, lie := pp.textures[o]; lie {
			continue
		}
		// LOCAL-CHANGE (infinite-theater-3d, onyx): a coh texture's register is an ordinal into the
		// raw texture records (infinite-library coh-binding.md): a material that binds it there
		// keeps its own (hauteurNiveauParNoms reads it), not the 1x1 default.
		if nom == nomHauteurCoh || nom == nomHauteurMacro {
			if _, lie := ordinalBitmap(pp, o); lie {
				continue
			}
		}
		pp.textures[o] = id
	}
}

// defautsDetail keeps, of a shader's default bitmaps, only the detail block's map.
// LOCAL-CHANGE (infinite-theater-3d, onyx): the Library (2070804) fills every unbound bitmap
// parameter from the shader's defaults. Measured on the installation's 17,284 materials (sgh_blueprint
// index, 2026-11-22), that lets a higher-priority surface entry match on a default placeholder
// (00002772) and replace the material's real bound color map on 246 materials (e.g. 05f83d42,
// shader 669c3e5e: 2e70b0ca -> 00002772). Only the detail map's default is applied until the
// Library settles which defaults the entry selection may use.
// (onyx, 2026-11-25) The base layer's coh texture defaults are kept too: no material on Recharge
// binds layer1_coh_texture / macro_coh_texture, and the five coh shaders traced (7e1afa31,
// 3ee58c8d, c0769d8f, e2962795, 71c12c90) all default it to 7e8f084b, a 1x1 (255, 255, 148)
// image; no surface entry reads these names, so the placeholder problem above does not arise.
func defautsDetail(d DefautsShader) DefautsShader {
	out := DefautsShader{}
	for _, nom := range []uint32{nomDetailNnhgMap, nomHauteurCoh, nomHauteurMacro} {
		if id, ok := d[nom]; ok {
			out[nom] = id
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// couchesParNoms lit les couches d'un shader de niveau, ou a defaut sa surface unique
// (surfaceParNoms) : nil si le shader ne nomme ni couche ni surface, ou si aucune n'a sa texture
// dans le materiau. Une couche sans texture est omise.
func couchesParNoms(params ParametresShader, pp postprocessLu) *Couches {
	if out := couchesDeNiveau(params, pp); out != nil {
		return out
	}
	// LOCAL-CHANGE (infinite-theater-3d, onyx), ported from infinite-library 33bd403: the
	// macro-layered object shaders (6fc2a2a7 and kin), whose names couchesDeNiveau never matches.
	if out := couchesMacroLayer(params, pp); out != nil {
		return out
	}
	return surfaceParNoms(params, pp)
}

// couchesDeNiveau lit les couches du gabarit de niveau (nomsCouches) et le masque macro.
func couchesDeNiveau(params ParametresShader, pp postprocessLu) *Couches {
	c := lecteurConstantes(pp.constantes)
	out := &Couches{JeuUV: jeuUVNiveau}
	if o, ok := params[nomMasqueMacro]; ok {
		out.Masque = pp.textures[o]
	}
	for i, n := range nomsCouches {
		if k, ok := n.lit(params, pp, c, i == 0, false); ok {
			k.Rang = i                      // LOCAL-CHANGE (infinite-theater-3d): see Couche.Rang
			litSpeculaire(&k, i, params, c) // LOCAL-CHANGE: Library layer F0
			k.Hauteur = litHauteur(i, nomsHauteur[i], params, c)
			if k.Sorte == CoucheDegrade {
				k.Matiere = litMatiere(nomsMatiere[i], params, c)
				if k.Matiere == nil && i == 0 {
					// LOCAL-CHANGE (infinite-theater-3d): the base layer's constant roughness
					// (infinite-library 4aacabf, couches_hauteur.go litMatiereBase).
					k.Matiere = litMatiereBase(params, c)
				}
			} else if k.Sorte == CoucheCouleur {
				// LOCAL-CHANGE (infinite-theater-3d): a color layer's roughness = R x white + black
				// and metal = A x metallic_white + metallic_black (423f2050 f4a173c7 L1132-L1143,
				// CONFIRMED), not the raw control channels; kept only where the constant metal is
				// exact (litMatiereCouleur).
				k.Matiere = litMatiereCouleur(nomsMatiere[i], params, c)
			}
			if i < 2 && k.Sorte == CoucheCouleur && k.Hauteur != nil && k.Controle == 0 {
				if o, ok := params[[2]uint32{0xff6c550e, 0x9e2295b4}[i]]; ok {
					k.Controle = pp.textures[o]
					k.TransfoControle = pp.transfo(o, c)
				}
			}
			// LOCAL-CHANGE (infinite-theater-3d, onyx): template layer 1's second control map
			// (Couche.ControleUV2), read only beside a primary one it cross-fades with.
			if i == 0 && k.Controle != 0 {
				k.ControleUV2 = controleUV2ParNoms(params, pp, c)
			}
			out.Couches = append(out.Couches, k)
		}
	}
	if len(out.Couches) == 0 {
		return nil
	}
	// LOCAL-CHANGE (infinite-theater-3d): a Forerunner level shader names its base outside the
	// template (couches_forerunner.go); without it the next layer would cover the whole surface.
	if out.Couches[0].Rang > 0 {
		if k, ok := baseForerunner(params, pp, c); ok {
			litSpeculaire(&k, 0, params, c) // LOCAL-CHANGE: Library base F0
			// LOCAL-CHANGE (infinite-theater-3d, onyx): the base's own constant roughness and
			// metal (layer1_base_roughness, layer1_metallic; litMatiereBase). Without them the
			// base drew non-metal: Origin's door panel (mat b005f47a, shader 71c12c90,
			// layer1_metallic = 1) showed its blue-grey as diffuse where the game draws a metal.
			k.Matiere = litMatiereBase(params, c)
			k.HorsGabarit = true
			out.Couches = append([]Couche{k}, out.Couches...)
		}
	}
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the level shaders that blend on a coh texture's
	// height (HauteurNiveau). A shader declaring macro_height_scale always does (program f0399499,
	// shader 7e1afa31, with no base height; program 72991dc4, shader 13dbef74, whose base layer
	// keeps a layer1_heightscale that the blend overlays with the macro height). A shader whose base
	// layer carries no layer1_heightscale, while a later layer has height settings, takes the "coh"
	// form (program 7ac74a0a). Checked after the Forerunner base is added: the coh family (3ee58c8d,
	// c0769d8f, e2962795, 71c12c90) reads its base there, outside the template.
	h := hauteurNiveauParNoms(params, pp, c)
	plusHaut := slices.ContainsFunc(out.Couches[1:], func(k Couche) bool { return k.Hauteur != nil })
	if h != nil && plusHaut && (h.Variante == "macro" || out.Couches[0].Hauteur == nil) {
		out.HauteurNiveau = h
	}
	// LOCAL-CHANGE (infinite-theater-3d, onyx), infinite-library ef1eda7: see Couches.Detail.
	out.Detail = detailParNoms(params, pp, c)
	// LOCAL-CHANGE (infinite-theater-3d, onyx): see Couches.Mouillure.
	out.Mouillure = mouillureParNoms(params, pp, c)
	// LOCAL-CHANGE (infinite-theater-3d, onyx): see Couches.MacroControle.
	out.MacroControle = macroControleParNoms(params, pp, c)
	return out
}

// LOCAL-CHANGE (infinite-theater-3d, onyx), ported from infinite-library ef1eda7: the shader's
// global detail block, one per material (not per template layer). Names recovered from the
// $Globals struct of the DXC-disassembled pixel programs of families 8819192e, 24d83521, df91cdd3
// (murmur3 of the identifier, as mapvar.LabelHash).
const (
	nomDetailNnhgMap          = 0xdb310134 // detail_nnhg_map_texture
	nomDetailTop              = 0x40450463 // detail_top_color
	nomDetailMid              = 0x4dfccda1 // detail_mid_color
	nomDetailBas              = 0x9e02dfae // detail_bottom_color
	nomDetailIntensiteNormale = 0x7dc392b5 // detail_normal_intensity
	nomDetailRugositeBlanc    = 0x1776aaad // detail_roughness_white
	nomDetailRugositeNoir     = 0x0ed1ba7f // detail_roughness_black
)

// detailParNoms lit le bloc detail d'un shader de niveau : nil quand le shader ne le declare pas,
// ou que le materiau ne lie pas sa texture packee (nnhg : R, V = normale tangente, alpha = indice
// du degrade). La meme image en `texture`, `controle` ET `normale`. Toujours melangee par
// superposition (Melange, MelangeNormale = 1) a pleine opacite, sans poids du masque macro.
func detailParNoms(params ParametresShader, pp postprocessLu, c lecteurConstantes) *Couche {
	o, ok := params[nomDetailNnhgMap]
	if !ok {
		return nil
	}
	id, ok := pp.textures[o]
	if !ok {
		return nil
	}
	tr := pp.transfo(o, c)
	k := &Couche{
		Sorte: CoucheDegrade, Opacite: 1, Melange: 1, MelangeNormale: 1,
		Bitmap: id, Transfo: tr,
		Controle: id, TransfoControle: tr,
		Normale: id, TransfoNormale: tr,
	}
	for _, d := range []struct {
		nom  uint32
		dest *[3]float32
	}{{nomDetailTop, &k.Haut}, {nomDetailMid, &k.Milieu}, {nomDetailBas, &k.Bas}} {
		if oo, ok := octetParam(params, d.nom); ok {
			*d.dest = c.rgb(oo)
		}
	}
	if oo, ok := octetParam(params, nomDetailIntensiteNormale); ok {
		k.IntensiteNormale = min(max(c.f(oo), 0), intensiteNormaleMax)
	}
	if ob, okb := octetParam(params, nomDetailRugositeBlanc); okb {
		if on, okn := octetParam(params, nomDetailRugositeNoir); okn {
			k.Matiere = &MatiereCouche{Blanc: c.f(ob), Noir: c.f(on)}
		}
	}
	return k
}

// lit rend la couche, ok=false quand le shader ne la declare pas ou que le materiau ne lie pas
// sa texture principale. Pour une surface (nomsSurfaces), l'entree est la famille du shader :
// une entree dont le principal est une carte de couleur ne se reconnait pas sur sa carte de
// controle secondaire (partagee entre familles de shaders), seule une forme rohg, dont la
// controle EST le principal, lit sa couche sur la controle.
func (n nomsCouche) lit(params ParametresShader, pp postprocessLu, c lecteurConstantes, premiere, surface bool) (Couche, bool) {
	texture := func(nom uint32) (uint32, Transfo, bool) {
		o, ok := params[nom]
		if nom == 0 || !ok {
			return 0, transfoNeutre, false
		}
		id, ok := pp.textures[o]
		return id, pp.transfo(o, c), ok
	}
	octet := func(nom uint32) (int, bool) { return octetParam(params, nom) }
	k := Couche{Opacite: 1}
	switch {
	case n.aTexture(texture, n.couleur):
		k.Sorte = CoucheCouleur
		k.Bitmap, k.Transfo, _ = texture(n.couleur)
		k.Teinte = [3]float32{1, 1, 1}
		if o, ok := octet(n.teinte); ok {
			k.Teinte = c.rgb(o)
		}
		k.Normale, k.TransfoNormale, _ = texture(n.normale)
		// LOCAL-CHANGE: use the alternate only when the primary normal is not bound.
		if !n.aTexture(texture, n.normale) && n.autreNormale != 0 {
			k.Normale, k.TransfoNormale, _ = texture(n.autreNormale)
		}
		k.Controle, k.TransfoControle, _ = texture(n.controle)
	case n.aTexture(texture, n.paquet):
		k.Sorte = CoucheDegrade
		k.Bitmap, k.Transfo, _ = texture(n.paquet)
		k.Normale, k.TransfoNormale = k.Bitmap, k.Transfo
	// LOCAL-CHANGE (infinite-theater-3d): `exigeCouleurs` forms need their gradient declared.
	case n.aTexture(texture, n.controle) && (!surface || (n.couleur == 0 && n.paquet == 0 && (!n.exigeCouleurs || declare(params, n.haut)))):
		k.Sorte = CoucheDegrade
		k.Bitmap, k.Transfo, _ = texture(n.controle)
		k.Controle, k.TransfoControle = k.Bitmap, k.Transfo
		k.Normale, k.TransfoNormale, _ = texture(n.normale)
	default:
		return Couche{}, false
	}
	if k.Sorte == CoucheDegrade {
		k.IndiceRouge = n.indiceRouge
		k.IndiceVert = n.indiceVert
		for _, d := range []struct {
			nom  uint32
			dest *[3]float32
		}{{n.haut, &k.Haut}, {n.milieu, &k.Milieu}, {n.bas, &k.Bas}} {
			if o, ok := octet(d.nom); ok {
				*d.dest = c.rgb(o)
			}
		}
	}
	if o, ok := octet(n.intensiteNormale); ok {
		k.IntensiteNormale = min(max(c.f(o), 0), intensiteNormaleMax)
	}
	if !premiere {
		n.litFondu(&k, params, c)
	}
	return k, true
}

// octetParam rend l'octet de constante d'un parametre nomme du shader ; ok=false pour un nom nul
// ou que le shader ne declare pas.
func octetParam(params ParametresShader, nom uint32) (int, bool) {
	o, ok := params[nom]
	return o, nom != 0 && ok
}

// litFondu lit comment une couche au-dessus de la premiere se fond dans les precedentes : son
// opacite (gardee dans [-1, 1]) et ses modes de melange, couleur et normale.
func (n nomsCouche) litFondu(k *Couche, params ParametresShader, c lecteurConstantes) {
	if o, ok := octetParam(params, n.opacite); ok {
		if a := c.f(o); a >= -1 && a <= 1 {
			k.Opacite = a
		}
	}
	if o, ok := octetParam(params, n.melange); ok {
		k.Melange = c.mode(o)
	}
	if o, ok := octetParam(params, n.melangeNormale); ok {
		k.MelangeNormale = c.mode(o)
	}
}

// declare : the shader declares the parameter (a zero name, not recorded, counts as declared).
func declare(params ParametresShader, nom uint32) bool {
	_, ok := params[nom]
	return nom == 0 || ok
}

func (n nomsCouche) aTexture(texture func(uint32) (uint32, Transfo, bool), nom uint32) bool {
	_, _, ok := texture(nom)
	return ok
}

// transfo rend la transformation de la texture de l'emplacement `o` : neutre quand son entree
// ne nomme aucun registre.
func (pp postprocessLu) transfo(o int, c lecteurConstantes) Transfo {
	r, ok := pp.transfos[o]
	if !ok || r < 0 {
		return transfoNeutre
	}
	return c.transfo(r * tailleRegistre)
}
