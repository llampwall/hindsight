// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from The Library's
// mapextractor/internal/himap/lut.go (infinite-library 85a64c2, 2026-11-22).
// Package himap — lut.go : la LUT de gradation de couleurs du niveau, la reference `bitm` du
// `cfxs` (camera_fx.go, +0x120). +0x218 (LUT2 ci-dessous) n'est PAS exportee ici : voir plus bas.
//
// SOURCE : les listings DXC de la famille de post-traitement `d8d54cf5`
// (%TEMP%\infinite-library-dxc\d8d54cf5_4da4b508_compute.txt). ATTENTION : `d8d54cf5` ecrit dans
// `hdrColorGrade`, un UAV RWTexture3D, a partir du ThreadId (listing :137-156, mis a l'echelle par
// la CONSTANTE LITTERALE 1/31 — confirmee dans le listing, pas une valeur de cbuffer) ; c'est donc
// probablement une passe qui CUIT la LUT combinee a partir des deux references du `cfxs`, pas la
// passe par-pixel qui l'applique au rendu (celle-ci reste a trouver). La forme de l'echantillonnage
// reste valide quelle que soit la passe qui l'utilise :
//
//	in : la sortie lineaire du tone-map pre-gradation (psPreGradeTonemapAndPaperWhite, listing
//	     :146-147), plus k*(saturate(in) - in) avec k = cb3 r0 .x (listing :268) ;
//	lut1 : coord = 0,5 + e1*(in - 0,5), e1 = cb2 r4 .xyz (listing :399-422) ; echantillonne a
//	     l'LOD 0 (SampleLevel, listing :423), index de texture cb2 r5 (sentinelle 0xF8000000 :
//	     bas 20 bits, sinon 18) ;
//	lut2 : enchaine sur la sortie de lut1, e2 = cb2 r8 .xyz (listing :427-447, SampleLevel listing
//	     :448), index cb2 r9 (meme sentinelle) ;
//	sortie : gamma cb2 r20 .z (psSdrGamma), paper white .w (psPaperWhite).
//
// e1/e2 (psLutParameters) sont des valeurs de cbuffer CUISINEES PAR LE JEU a l'execution (lues
// symboliquement dans le listing, jamais une valeur numerique) : elles ne sont pas dans le `cfxs`.
// La forme 0,5 + e*(in - 0,5) est le remap demi-texel standard d'un axe a N pas (texel centers a
// (i+0,5)/N) ; e = (N-1)/N est la SEULE valeur qui rend ce remap exact. Pour LUT1 (N=32, confirme
// par le decodage), e1 = 31/32 = 0,96875 est donc DEDUIT DE LA FORME, pas lu d'un cbuffer ; le
// listing utilise d'ailleurs la constante litterale 1/31 ailleurs (ThreadId -> index normalise,
// listing :143-145), ce qui recoupe N=32 pour cette meme famille. L'axe (R sur X, G sur Y, B sur
// Z) est confirme par TestLUTAxisOrder (lut_test.go, qui prouve le mapping bout en bout sur une
// LUT synthetique a marqueurs de coin) et recoupe l'ordre des coordonnees SampleLevel du listing
// (coord0 vient du R gradee, coord1 du G, coord2 du B — natif d'un Texture3D, X=U, Y=V, Z=W).
//
// L'extra porte donc LUT1 decodee avec sa reference, avec la formule en note ; table et preuves :
// docs/SOLVED.md.
//
// Le premier slot (LUT1, +0x120) est echantillonne comme un Texture3D (listing :423) : un cube de
// gradation 32x32x32 b8g8r8a8_unorm confirme (les 8 bits unorm sont lineaires, pas sRGB). Le
// deuxieme slot (LUT2, +0x218) pointe, sur la plupart des cartes, sur une texture 1280x720x1
// (bc1/bc7) — une texture 2D de resolution ecran, pas un cube ; RIEN dans le listing ne prouve que
// CE bitm precis alimente reellement `psLutParameters[4]` (l'index de texture est resolu a
// l'execution par le moteur, hors de portee du listing statique) plutot qu'une autre passe
// (vignette, lens-dirt) qui utiliserait le meme mecanisme bindless `srv3DTextures`. LUT2 reste
// donc NON PROUVEE comme LUT de gradation et n'est PAS exportee dans `levelupGrade` ; LitGrade la
// decode encore pour la documentation (table docs/SOLVED.md) mais extrasGrade l'ignore.
package himap

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"strings"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/bitmapdecode"
)

// CleGradeGLB : la cle de `scenes[0].extras` qui porte les LUT de gradation du niveau.
const CleGradeGLB = "levelupGrade"

// LUT : une LUT de gradation decodee.
type LUT struct {
	// Taille : largeur, hauteur, profondeur du cube.
	Taille [3]int
	// Format : le nom du format du bitmap (bitm.xml).
	Format string
	// Lineaire : les valeurs RGBA lineaires, dans l'ordre de stockage (tranches a la suite).
	Lineaire []float32
}

// Strip aplatit la LUT en une image 2D de w x (h*d) texels : les tranches B empilees de bas en
// haut, encodees sRGB sur un blanc de 1 — les valeurs lineaires en [0, 1] passent inchangees.
func (l LUT) Strip() *image.NRGBA {
	w, h, d := l.Taille[0], l.Taille[1], l.Taille[2]
	return bitmapdecode.ToneMapShared(l.Lineaire, w, h*d, 1)
}

// Echantillon lit, au plus proche, le texel a (r, g, b) dans [0, 1]^3 d'une LUT decodee : r
// adresse l'axe X du cube, g l'axe Y, b l'axe Z (storage order de Lineaire, confirme par
// TestLUTAxisOrder contre l'ordre des coordonnees SampleLevel du listing du shader : coord0 vient
// du R de la couleur gradee, coord1 du G, coord2 du B — l'ordre natif d'un Texture3D, X=U, Y=V,
// Z=W). r/g/b hors de [0, 1] sont pinces avant l'indexation.
func (l LUT) Echantillon(r, g, b float64) (rr, gg, bb, aa float32) {
	w, h, d := l.Taille[0], l.Taille[1], l.Taille[2]
	pince := func(v float64) float64 {
		if v < 0 {
			return 0
		}
		if v > 1 {
			return 1
		}
		return v
	}
	ix := int(math.Round(pince(r) * float64(w-1)))
	iy := int(math.Round(pince(g) * float64(h-1)))
	iz := int(math.Round(pince(b) * float64(d-1)))
	i := ((iz*h+iy)*w + ix) * 4
	return l.Lineaire[i], l.Lineaire[i+1], l.Lineaire[i+2], l.Lineaire[i+3]
}

// decodeLUT decode un niveau de LUT : un cube brut lineaire (flottant 24/25, ou unorm 8 bits
// 10/11) passe par DecodeLinear, une texture 2D compressees (bc1/bc7, profondeur 1 — le second
// slot du `cfxs` pointe sur des textures d'effet 1280x720) passe par Decode dont les octets
// unorm sont deja lineaires.
func decodeLUT(octets []byte, e enteteBitmap, fm bitmapdecode.Format, l bitmapdecode.Layout) (LUT, error) {
	if !fm.Compressed() {
		lin, err := fm.DecodeLinear(octets, e.larg, e.haut, e.prof, l)
		if err != nil {
			return LUT{}, fmt.Errorf("himap: decodage LUT %dx%dx%d : %w", e.larg, e.haut, e.prof, err)
		}
		return LUT{Taille: [3]int{e.larg, e.haut, e.prof}, Format: fm.Name, Lineaire: lin}, nil
	}
	if e.prof != 1 {
		return LUT{}, fmt.Errorf("himap: LUT %s compressees de profondeur %d", fm.Name, e.prof)
	}
	img, err := fm.Decode(octets, e.larg, e.haut, l)
	if err != nil {
		return LUT{}, fmt.Errorf("himap: decodage LUT %dx%d : %w", e.larg, e.haut, err)
	}
	lin := make([]float32, len(img.Pix))
	for i, b := range img.Pix {
		lin[i] = float32(b) / 255
	}
	return LUT{Taille: [3]int{e.larg, e.haut, 1}, Format: fm.Name, Lineaire: lin}, nil
}

// LitLUT decode la LUT du premier bitmap du tag `bitm` `id` : le plus grand niveau de mip
// disponible, tel qu'il est stocke.
func LitLUT(idx *ModuleIndex, id uint32) (LUT, error) {
	m, f, ok := idx.entree(id)
	if !ok || f.Group != GroupeBitmap {
		return LUT{}, fmt.Errorf("himap: bitmap LUT %#x absent des modules indexes", id)
	}
	brut, err := m.Extract(f)
	if err != nil {
		return LUT{}, err
	}
	// Le lecteur de tag refuse des octets en trop : les pixels en ligne restent hors de sa vue.
	tag := brut
	if n := f.HeaderSize + f.TagDataSize; n > 0 && n <= len(brut) {
		tag = brut[:n]
	}
	e, err := litEnteteBitmap(tag)
	if err != nil {
		return LUT{}, err
	}
	fm, ok := bitmapdecode.Lookup(e.format)
	if !ok {
		return LUT{}, fmt.Errorf("%w : %d", ErrFormatBitmap, e.format)
	}
	if f.ActualResourceSize > 0 {
		return decodeLUT(f.Donnees(brut), e, fm, bitmapdecode.Tight)
	}
	niveaux, err := niveauxBitmap(m, f, e.nombre)
	if err != nil {
		return LUT{}, err
	}
	derniere := fmt.Errorf("himap: bitmap LUT sans niveau lisible")
	for k := 0; k < len(niveaux); k++ {
		r := niveaux[len(niveaux)-1-k]
		octets, err := m.Extract(r)
		if err != nil {
			derniere = err
			continue
		}
		d := r.Donnees(octets)
		l, h, p := max(e.larg>>k, 1), max(e.haut>>k, 1), max(e.prof>>k, 1)
		if t, err := decodeLUT(d, enteteBitmap{larg: l, haut: h, prof: p, format: e.format},
			fm, fm.ResourceLayout3D(len(d), l, h, p)); err == nil {
			return t, nil
		} else {
			derniere = err
		}
	}
	return LUT{}, derniere
}

// Grade : les LUT de gradation du niveau, tels que les designe son `cfxs`.
type Grade struct {
	LUT1ID, LUT2ID uint32 // les references `bitm` (0 : vide)
	LUT1, LUT2     LUT
}

// LitGrade lit les LUT de la structure jouee, du `cfxs` que designent ses sources de lumiere.
// ok=false sans LUT nommee (ou `ErrSansExposition`, comme LitCameraFX).
func LitGrade(src SourcesLumiere) (*Grade, bool, error) {
	_, raw, err := cfxsOf(src)
	if err != nil {
		return nil, false, err
	}
	r, err := litCameraFXCfxs(raw)
	if err != nil {
		return nil, false, err
	}
	if r.LUT1 == 0 && r.LUT2 == 0 {
		return nil, false, nil
	}
	idx, err := NewModuleIndex(modulesLUT(src)...)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = idx.Close() }()
	g := &Grade{LUT1ID: r.LUT1, LUT2ID: r.LUT2}
	if r.LUT1 != 0 {
		if g.LUT1, err = LitLUT(idx, r.LUT1); err != nil {
			return nil, false, err
		}
	}
	if r.LUT2 != 0 {
		if g.LUT2, err = LitLUT(idx, r.LUT2); err != nil {
			return nil, false, err
		}
	}
	return g, true, nil
}

// modulesLUT rend les modules ou chercher les LUT de gradation du niveau : le module `pc` de la
// carte porte les LUT propres au niveau (btb_drydock en porte un), les modules globaux du depot
// portent celles partagees entre cartes (les defauts `bba3c6c3`/`00404fb1` vivent dans
// `pc/globals/common-rtx-new`), et les variantes `any` des reglages sont gardees au cas ou.
// Seuls les fichiers presents sont rendus ; le module de la carte est en tete, comme partout.
func modulesLUT(src SourcesLumiere) []string {
	var out []string
	vus := map[string]bool{}
	ajoute := func(p string) {
		if p == "" {
			return
		}
		k := strings.ToLower(filepath.Clean(p))
		if vus[k] {
			return
		}
		vus[k] = true
		if _, err := os.Stat(p); err == nil {
			out = append(out, p)
		}
	}
	ajoute(src.ModuleCarte)
	ajoute(src.ModuleStructure)
	for _, m := range src.ModulesReglages {
		ajoute(m)
	}
	racine, ok := racineDepot(src.ModuleCarte)
	if !ok {
		racine, ok = racineDepot(src.ModuleStructure)
	}
	if ok {
		for _, nom := range []string{"common-rtx-new.module", "globals-rtx-new.module"} {
			ajoute(filepath.Join(racine, "pc", "globals", nom))
			ajoute(filepath.Join(racine, "any", "globals", nom))
		}
	}
	return out
}

// extrasGrade rend l'extra `levelupGrade` : LUT1 du niveau (la cube de gradation confirmee),
// aplatie en une image PNG (les tranches B empilees de bas en haut, sRGB sur un blanc de 1), avec
// sa reference `bitm`, sa taille et son format ; plus la formule, dont l'echelle e1 est deduite de
// sa forme (le remap demi-texel standard d'un axe a 32 pas, 0,5+(31/32)*(in-0,5) — pas une valeur
// de cbuffer lue). LUT2 (`cfxs` +0x218) N'EST PAS exportee : son `bitm` est une texture 1280x720
// de profondeur 1, pas un cube, et rien dans le listing ne prouve qu'elle alimente reellement un
// `psLutParameters[n]` plutot qu'une autre passe (vignette, lens-dirt) — voir docs/SOLVED.md.
// Nil sans LUT1.
func extrasGrade(doc *gltfDoc, bin *tamponGLB, g *Grade) map[string]any {
	if g == nil || g.LUT1ID == 0 {
		return nil
	}
	v := map[string]any{
		"formula": "out = lutA(0.5 + e1*(in-0.5)); in = linear pre-grade tonemapped color; " +
			"e1 is inferred from shape as the standard half-texel remap for a 32-step axis " +
			"((n-1)/n = 31/32), not a value read from a cbuffer",
		"note": "formula traced in docs/SOLVED.md; strip is B-slices stacked bottom to top; " +
			"LUT2 (cfxs +0x218) is not exported here, unresolved (see docs/SOLVED.md)",
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, g.LUT1.Strip()); err != nil {
		return nil
	}
	v["lut1"] = map[string]any{
		"bitmap":  g.LUT1ID,
		"size":    g.LUT1.Taille,
		"format":  g.LUT1.Format,
		"texture": ajouteImage(doc, bin, buf.Bytes(), mimePNG),
	}
	return v
}
